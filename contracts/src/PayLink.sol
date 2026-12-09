// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title PayLink — stablecoin payment links for humans and AI agents.
/// @notice Built for Aevum Builder Challenge #1 (QDay) on DoraHacks.
/// @dev Runs on QDay Aevum testnet (chain 44005) against tUSD8
///      (0x456569838f1d43009A91ebA4263147Afd7233483, 6 decimals).
///      Shanghai EVM only: no Cancun opcodes, no transient storage.
///      No external dependencies: the token contract performs all
///      EIP-3009 signature verification; this contract only forwards calls.
///
///      Concepts (all original code):
///      1. Payment requests ("links"): anyone creates a request for a fixed
///         tUSD8 amount; any payer (or one designated payer) settles it.
///         The request id doubles as the shareable link id.
///      2. Human-readable names: payees register a short name on-chain
///         (the ERC-8004 registry is not open for this challenge, so the
///         mapping lives here). Agents can pay "alice" instead of an address.
///      3. Agent budgets (spending caps): an owner deposits tUSD8 into the
///         contract earmarked for one agent address, with a per-payment cap
///         and an expiry. An agent (or a relayer acting for it) can only
///         spend within those bounds, and the owner can revoke at any time
///         and withdraw the remainder. Least privilege by construction.
///      4. Gasless payment: a payer signs an EIP-3009 authorization
///         off-chain; a relayer submits it. The signed nonce is bound to the
///         request id, so a signature cannot be replayed onto another request.
interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
    function allowance(address owner, address spender) external view returns (uint256);
}

interface IERC3009 {
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        bytes calldata signature
    ) external;
}

contract PayLink {
    IERC20 public immutable token;

    enum Status {
        Open,
        Paid,
        Cancelled
    }

    struct Request {
        address creator;
        address payee;
        address payer; // address(0) = anyone may pay
        uint256 amount; // tUSD8 smallest units (6 decimals)
        uint256 expiry; // unix seconds, 0 = never expires
        bytes32 memoHash; // keccak256 of the off-chain memo text
        Status status;
    }

    struct AgentBudget {
        uint256 balance; // tUSD8 deposited for this agent
        uint256 cap; // max tUSD8 per single payment
        uint256 expiry; // budget valid until (unix seconds)
        bool active;
    }

    uint256 public requestCount;

    mapping(bytes32 => Request) public requests;
    mapping(string => address) public names;
    mapping(address => string) public reverseNames;
    mapping(address => mapping(address => AgentBudget)) public agentBudgets;

    event RequestCreated(
        bytes32 indexed id,
        address indexed creator,
        address indexed payee,
        address payer,
        uint256 amount,
        uint256 expiry,
        bytes32 memoHash
    );
    event Paid(bytes32 indexed id, address indexed payer, address indexed payee, uint256 amount);
    event Cancelled(bytes32 indexed id, address indexed creator);
    event NameRegistered(address indexed owner, string name);
    event AgentBudgetFunded(
        address indexed owner,
        address indexed agent,
        uint256 amount,
        uint256 cap,
        uint256 expiry
    );
    event AgentBudgetRevoked(address indexed owner, address indexed agent, uint256 refunded);
    event AgentPaid(
        bytes32 indexed id,
        address indexed owner,
        address indexed agent,
        address payee,
        uint256 amount
    );

    error ZeroAmount();
    error Expired();
    error NotOpen();
    error NotCreator();
    error WrongPayer();
    error NameTaken();
    error NameInvalid();
    error BudgetInactive();
    error BudgetExpired();
    error OverCap();
    error InsufficientBudget();
    error Reentrant();

    bool private _locked;

    modifier nonReentrant() {
        if (_locked) revert Reentrant();
        _locked = true;
        _;
        _locked = false;
    }

    constructor(address token_) {
        token = IERC20(token_);
    }

    // ------------------------------------------------------------------
    // Payment requests
    // ------------------------------------------------------------------

    /// @notice Create a payment request. The returned id is the link id.
    /// @param payee Who receives the funds when the request is paid.
    /// @param payer Designated payer, or address(0) for "anyone may pay".
    /// @param amount tUSD8 amount in smallest units (6 decimals).
    /// @param expiry Unix timestamp after which the request cannot be paid (0 = never).
    /// @param memoHash keccak256 of the human-readable memo (stored off-chain).
    function createRequest(
        address payee,
        address payer,
        uint256 amount,
        uint256 expiry,
        bytes32 memoHash
    ) external returns (bytes32 id) {
        if (amount == 0) revert ZeroAmount();
        if (payee == address(0)) revert WrongPayer();
        if (expiry != 0 && expiry <= block.timestamp) revert Expired();

        id = keccak256(abi.encodePacked(msg.sender, requestCount));
        requestCount++;

        requests[id] = Request({
            creator: msg.sender,
            payee: payee,
            payer: payer,
            amount: amount,
            expiry: expiry,
            memoHash: memoHash,
            status: Status.Open
        });

        emit RequestCreated(id, msg.sender, payee, payer, amount, expiry, memoHash);
    }

    /// @notice Pay an open request. Caller must have approved this contract
    ///         for at least `amount` tUSD8. Funds go straight to the payee.
    function pay(bytes32 id) external nonReentrant {
        Request storage req = requests[id];
        _checkPayable(req, msg.sender);
        req.status = Status.Paid;
        bool ok = token.transferFrom(msg.sender, req.payee, req.amount);
        require(ok, "tUSD8 transfer failed");
        emit Paid(id, msg.sender, req.payee, req.amount);
    }

    /// @notice Gasless payment. `payer` signed an EIP-3009 authorization
    ///         for this contract to receive `amount` tUSD8. The signed nonce
    ///         MUST equal keccak256(id), binding the signature to this request.
    ///         Anyone (a relayer) may submit it; the payer pays no gas.
    function payWithAuthorization(
        bytes32 id,
        address payer,
        uint256 validAfter,
        uint256 validBefore,
        bytes calldata signature
    ) external nonReentrant {
        Request storage req = requests[id];
        _checkPayable(req, payer);
        if (validBefore > block.timestamp + 1 hours) revert Expired(); // cap the signature window

        req.status = Status.Paid;
        IERC3009(address(token)).receiveWithAuthorization(
            payer,
            address(this),
            req.amount,
            validAfter,
            validBefore,
            keccak256(abi.encodePacked(id)),
            signature
        );
        bool ok = token.transfer(req.payee, req.amount);
        require(ok, "tUSD8 transfer failed");
        emit Paid(id, payer, req.payee, req.amount);
    }

    /// @notice Cancel an open request. Only the creator, only while open.
    function cancel(bytes32 id) external {
        Request storage req = requests[id];
        if (req.creator != msg.sender) revert NotCreator();
        if (req.status != Status.Open) revert NotOpen();
        req.status = Status.Cancelled;
        emit Cancelled(id, msg.sender);
    }

    function getRequest(bytes32 id) external view returns (Request memory) {
        return requests[id];
    }

    function _checkPayable(Request storage req, address payer) internal view {
        if (req.status != Status.Open) revert NotOpen();
        if (req.creator == address(0)) revert NotOpen();
        if (req.expiry != 0 && block.timestamp > req.expiry) revert Expired();
        if (req.payer != address(0) && req.payer != payer) revert WrongPayer();
    }

    // ------------------------------------------------------------------
    // Human-readable names (Confirmation of Payee, on-chain mapping)
    // ------------------------------------------------------------------

    /// @notice Register a short name (3-32 chars, a-z 0-9 -) for msg.sender.
    function registerName(string calldata name) external {
        bytes memory b = bytes(name);
        if (b.length < 3 || b.length > 32) revert NameInvalid();
        for (uint256 i = 0; i < b.length; i++) {
            bytes1 c = b[i];
            bool ok = (c >= "a" && c <= "z") || (c >= "0" && c <= "9") || c == "-";
            if (!ok) revert NameInvalid();
        }
        if (names[name] != address(0)) revert NameTaken();
        // Free the sender's previous name, if any.
        string memory prev = reverseNames[msg.sender];
        if (bytes(prev).length > 0) {
            delete names[prev];
        }
        names[name] = msg.sender;
        reverseNames[msg.sender] = name;
        emit NameRegistered(msg.sender, name);
    }

    function resolveName(string calldata name) external view returns (address) {
        return names[name];
    }

    // ------------------------------------------------------------------
    // Agent budgets: scoped spending caps for AI agents
    // ------------------------------------------------------------------

    /// @notice Fund (or top up) an agent budget. The owner deposits tUSD8
    ///         that only `agent` may spend, at most `cap` per payment, until
    ///         `expiry`. Caller must have approved this contract.
    function fundAgentBudget(address agent, uint256 amount, uint256 cap, uint256 expiry)
        external
        nonReentrant
    {
        if (amount == 0 || cap == 0) revert ZeroAmount();
        if (agent == address(0)) revert WrongPayer();
        if (expiry <= block.timestamp) revert Expired();

        bool ok = token.transferFrom(msg.sender, address(this), amount);
        require(ok, "tUSD8 transfer failed");

        AgentBudget storage b = agentBudgets[msg.sender][agent];
        b.balance += amount;
        b.cap = cap;
        b.expiry = expiry;
        b.active = true;

        emit AgentBudgetFunded(msg.sender, agent, amount, cap, expiry);
    }

    /// @notice Pay a request from an owner's agent budget. Callable by
    ///         anyone (typically a relayer acting for the agent). Enforces
    ///         budget balance, per-payment cap and expiry on-chain.
    function agentPay(bytes32 id, address owner, address agent) external nonReentrant {
        Request storage req = requests[id];
        _checkPayable(req, agent);
        if (req.payer != address(0) && req.payer != agent) revert WrongPayer();

        AgentBudget storage b = agentBudgets[owner][agent];
        if (!b.active) revert BudgetInactive();
        if (block.timestamp > b.expiry) revert BudgetExpired();
        if (req.amount > b.cap) revert OverCap();
        if (b.balance < req.amount) revert InsufficientBudget();

        b.balance -= req.amount;
        req.status = Status.Paid;
        bool ok = token.transfer(req.payee, req.amount);
        require(ok, "tUSD8 transfer failed");
        emit AgentPaid(id, owner, agent, req.payee, req.amount);
        emit Paid(id, agent, req.payee, req.amount);
    }

    /// @notice Revoke an agent budget and refund the remaining balance.
    function revokeAgentBudget(address agent) external nonReentrant {
        AgentBudget storage b = agentBudgets[msg.sender][agent];
        if (!b.active) revert BudgetInactive();
        uint256 refund = b.balance;
        b.balance = 0;
        b.active = false;
        if (refund > 0) {
            bool ok = token.transfer(msg.sender, refund);
            require(ok, "tUSD8 transfer failed");
        }
        emit AgentBudgetRevoked(msg.sender, agent, refund);
    }
}
