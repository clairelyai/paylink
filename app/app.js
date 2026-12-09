// PayLink frontend — wallet + contract calls against Aevum testnet (44005).
// Reads config from the server (/api/config) so the contract address is never
// hard-coded here. Requires MetaMask (or any injected EIP-1193 wallet).
(function () {
  "use strict";

  const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483";
  const CHAIN_ID = 44005;
  const CHAIN_HEX = "0xABE5";
  const RPC_URL = "https://rpc-test.qday.info";
  const EXPLORER = "https://explorer-test.qday.info";

  const ERC20_ABI = [
    "function approve(address spender, uint256 amount) returns (bool)",
    "function allowance(address owner, address spender) view returns (uint256)",
    "function balanceOf(address account) view returns (uint256)",
    "function decimals() view returns (uint8)",
  ];

  let config = null;
  let provider = null; // ethers BrowserProvider
  let signer = null;
  let account = null;
  let link = null; // PayLink contract (signer)
  let linkRead = null; // PayLink contract (read-only provider)

  // Share links point at the public demo when the server runs against the
  // testnet (config.shareBase); otherwise the page's own origin.
  const shareBase = () => (config && config.shareBase) || location.origin;
  let token = null; // tUSD8 (signer)
  let currentPayId = null;

  const $ = (id) => document.getElementById(id);
  const fmt = (units) => (Number(units) / 1e6).toString();
  const units = (str) => ethers.parseUnits(String(str), 6);
  const short = (a) => (a ? a.slice(0, 6) + "…" + a.slice(-4) : "");
  const txLink = (h) => `<a href="${EXPLORER}/tx/${h}" target="_blank" rel="noopener">${short(h)}</a>`;

  function toast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.style.display = "block";
    setTimeout(() => (t.style.display = "none"), 3500);
  }

  function setResult(id, html) {
    $(id).innerHTML = html;
  }

  async function api(path, opts) {
    const res = await fetch(path, {
      ...opts,
      headers: { "Content-Type": "application/json", ...(opts?.headers || {}) },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `request failed (${res.status})`);
    return data;
  }

  // ---- init -----------------------------------------------------------
  async function init() {
    if (!window.ethers) {
      $("configLine").textContent = "ethers.js failed to load — check your connection and reload.";
      return;
    }
    try {
      config = await api("/api/config");
    } catch (e) {
      // Static hosting (public demo): no server, so fall back to the
      // testnet addresses in config.json. Wallet flows work; the Agent
      // console, dashboard list and gasless relay need the server (README).
      try {
        config = await (await fetch("config.json")).json();
      } catch (e2) {
        $("configLine").textContent = "Server API unreachable — start the PayLink server (see README).";
        return;
      }
    }
    const linkAddr = config.payLink;
    $("configLine").innerHTML = linkAddr
      ? `Chain ${config.chainId} (Aevum testnet) · PayLink <a href="${EXPLORER}/address/${linkAddr}" target="_blank" rel="noopener">${short(linkAddr)}</a> · tUSD8 ${short(config.token)}`
      : `Chain ${config.chainId} (Aevum testnet) · PayLink not deployed yet — run scripts/deploy.mjs first.`;

    // Deep link: #/pay/<id>
    const m = location.hash.match(/#\/pay\/(0x[0-9a-fA-F]{64})/);
    if (m) {
      switchTab("pay");
      $("payId").value = m[1];
      loadRequest();
    }

    if (window.ethereum) {
      window.ethereum.on("accountsChanged", () => location.reload());
      window.ethereum.on("chainChanged", () => location.reload());
    }
  }

  function switchTab(name) {
    document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
    document.querySelectorAll(".panel").forEach((p) => p.classList.toggle("hidden", p.id !== `tab-${name}`));
  }
  document.querySelectorAll(".tab").forEach((b) => b.addEventListener("click", () => switchTab(b.dataset.tab)));

  // ---- wallet ---------------------------------------------------------
  async function connect() {
    if (!window.ethereum) {
      toast("No wallet found — install MetaMask first.");
      return;
    }
    provider = new ethers.BrowserProvider(window.ethereum);
    const net = await provider.getNetwork();
    if (Number(net.chainId) !== CHAIN_ID) {
      await switchNetwork();
      provider = new ethers.BrowserProvider(window.ethereum);
    }
    const accounts = await provider.send("eth_requestAccounts", []);
    account = accounts[0];
    signer = await provider.getSigner();
    link = new ethers.Contract(config.payLink, window.PAYLINK_ABI, signer);
    linkRead = new ethers.Contract(config.payLink, window.PAYLINK_ABI, provider);
    token = new ethers.Contract(TUSD8, ERC20_ABI, signer);
    $("connectBtn").textContent = short(account);
    const badge = $("netBadge");
    badge.textContent = "Aevum testnet · " + short(account);
    badge.classList.add("ok");
    $("createPayee").placeholder = account + " (you)";
    toast("Wallet connected.");
  }

  async function switchNetwork() {
    try {
      await window.ethereum.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: CHAIN_HEX }],
      });
    } catch (e) {
      if (e.code === 4902) {
        await window.ethereum.request({
          method: "wallet_addEthereumChain",
          params: [
            {
              chainId: CHAIN_HEX,
              chainName: "QDay Aevum Testnet",
              nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 },
              rpcUrls: [RPC_URL],
              blockExplorerUrls: [EXPLORER],
            },
          ],
        });
      } else {
        throw e;
      }
    }
  }

  $("connectBtn").addEventListener("click", () => connect().catch((e) => toast(e.message)));
  $("addNetworkBtn").addEventListener("click", () =>
    switchNetwork().then(() => toast("Aevum network added.")).catch((e) => toast(e.message))
  );

  function needWallet() {
    if (!signer || !link) {
      toast("Connect your wallet first.");
      return false;
    }
    return true;
  }

  async function resolvePayerInput(text) {
    const t = (text || "").trim();
    if (!t) return ethers.ZeroAddress;
    if (ethers.isAddress(t)) return t;
    // A registered name: resolve on-chain.
    const addr = await linkRead.resolveName(t.toLowerCase());
    if (addr === ethers.ZeroAddress) throw new Error(`name '${t}' is not registered on-chain`);
    return addr;
  }

  // ---- create ---------------------------------------------------------
  $("createBtn").addEventListener("click", async () => {
    if (!needWallet()) return;
    const btn = $("createBtn");
    btn.disabled = true;
    try {
      const payee = $("createPayee").value.trim() || account;
      if (!ethers.isAddress(payee)) throw new Error("payee must be an address");
      const amount = $("createAmount").value.trim();
      if (!amount || Number(amount) <= 0) throw new Error("enter an amount greater than 0");
      const payer = await resolvePayerInput($("createPayer").value);
      const hours = Number($("createExpiry").value || 0);
      const expiry = hours > 0 ? Math.floor(Date.now() / 1000) + hours * 3600 : 0;
      const memo = $("createMemo").value.trim();
      const memoHash = ethers.keccak256(ethers.toUtf8Bytes(memo));
      const tx = await link.createRequest(payee, payer, units(amount), expiry, memoHash, { type: 0 });
      setResult("createResult", `Creating… tx ${txLink(tx.hash)}`);
      const rc = await tx.wait();
      const ev = rc.logs.map((l) => { try { return link.interface.parseLog(l); } catch { return null; } })
        .find((e) => e && e.name === "RequestCreated");
      const id = ev.args.id;
      const linkUrl = `${shareBase()}${location.pathname}#/pay/${id}`;
      setResult(
        "createResult",
        `✅ Payment link created\nID: ${id}\nAmount: ${amount} tUSD8 → ${short(payee)}\n` +
        `Link: ${linkUrl}\nTx: ${txLink(rc.hash)}\n` +
        `Share the link — anyone with tUSD8 on Aevum testnet can pay it.`
      );
      toast("Payment link created.");
    } catch (e) {
      setResult("createResult", "❌ " + (e.reason || e.message));
    } finally {
      btn.disabled = false;
    }
  });

  // ---- pay ------------------------------------------------------------
  // Read one request: prefer the server, fall back to a direct chain read
  // so the public static demo works without a server.
  async function readRequest(id) {
    try {
      return await api(`/api/request/${id}`);
    } catch (e) {
      const ro = linkRead || new ethers.Contract(config.payLink, window.PAYLINK_ABI, new ethers.JsonRpcProvider(RPC_URL));
      const r = await ro.getRequest(id);
      if (r.creator === ethers.ZeroAddress) throw new Error("request not found");
      return {
        id, creator: r.creator, payee: r.payee, payer: r.payer,
        amount: r.amount.toString(), amountDisplay: (Number(r.amount) / 1e6).toString(),
        expiry: Number(r.expiry), status: Number(r.status),
      };
    }
  }

  async function loadRequest() {
    const id = $("payId").value.trim();
    if (!/^0x[0-9a-fA-F]{64}$/.test(id)) {
      setResult("payDetail", "Enter a 32-byte request id (0x… 64 hex chars).");
      return;
    }
    try {
      const data = await readRequest(id);
      currentPayId = id;
      const status = ["Open", "Paid", "Cancelled"][data.status];
      const expiry = data.expiry ? new Date(data.expiry * 1000).toLocaleString() : "never";
      setResult(
        "payDetail",
        `Request ${id}\nPayee: ${data.payee}\nAmount: ${data.amountDisplay} tUSD8\n` +
        `Status: ${status}\nExpires: ${expiry}\nPayer: ${data.payer === ethers.ZeroAddress ? "anyone" : data.payer}`
      );
      $("payActions").classList.toggle("hidden", data.status !== 0);
      if (data.status !== 0) setResult("payResult", `This request is ${status.toLowerCase()} and cannot be paid.`);
    } catch (e) {
      setResult("payDetail", "❌ " + e.message);
    }
  }
  $("loadBtn").addEventListener("click", loadRequest);

  $("approvePayBtn").addEventListener("click", async () => {
    if (!needWallet() || !currentPayId) return;
    try {
      const data = await readRequest(currentPayId);
      const tx = await token.approve(config.payLink, data.amount, { type: 0 });
      setResult("payResult", `Approving… tx ${txLink(tx.hash)}`);
      await tx.wait();
      setResult("payResult", "✅ Approved. Now press “Pay now”.");
    } catch (e) {
      setResult("payResult", "❌ " + (e.reason || e.message));
    }
  });

  $("payBtn").addEventListener("click", async () => {
    if (!needWallet() || !currentPayId) return;
    try {
      const tx = await link.pay(currentPayId, { type: 0 });
      setResult("payResult", `Paying… tx ${txLink(tx.hash)}`);
      await tx.wait();
      setResult("payResult", `✅ Paid! Tx ${txLink(tx.hash)}\nThe payee received the tUSD8 on Aevum testnet.`);
      loadRequest();
    } catch (e) {
      setResult("payResult", "❌ " + (e.reason || e.message));
    }
  });

  $("gaslessBtn").addEventListener("click", async () => {
    if (!needWallet() || !currentPayId) return;
    try {
      const data = await api(`/api/request/${currentPayId}`);
      const nowSec = Math.floor(Date.now() / 1000);
      const validBefore = nowSec + 3600;
      const domain = { name: "tUSD8", version: "2", chainId: CHAIN_ID, verifyingContract: TUSD8 };
      const types = {
        ReceiveWithAuthorization: [
          { name: "from", type: "address" },
          { name: "to", type: "address" },
          { name: "value", type: "uint256" },
          { name: "validAfter", type: "uint256" },
          { name: "validBefore", type: "uint256" },
          { name: "nonce", type: "bytes32" },
        ],
      };
      const nonce = ethers.keccak256(ethers.solidityPacked(["bytes32"], [currentPayId]));
      const value = {
        from: account,
        to: config.payLink,
        value: data.amount,
        validAfter: 0,
        validBefore,
        nonce,
      };
      const signature = await signer.signTypedData(domain, types, value);
      setResult("payResult", "Signature ready — the relayer is submitting it (you pay no gas)…");
      const res = await api("/api/relay/pay", {
        method: "POST",
        body: JSON.stringify({ id: currentPayId, from: account, validAfter: 0, validBefore, signature }),
      });
      setResult("payResult", `✅ Paid gaslessly! Tx ${txLink(res.txHash)}`);
      loadRequest();
    } catch (e) {
      setResult("payResult", "❌ " + (e.reason || e.message));
    }
  });

  // ---- my links ---------------------------------------------------------
  $("refreshMineBtn").addEventListener("click", async () => {
    const list = $("mineList");
    list.innerHTML = "Loading…";
    try {
      const addr = account ? `?address=${account}` : "";
      const data = await api(`/api/requests${addr}`);
      if (data.count === 0) {
        list.innerHTML = "<p class='muted'>No requests yet. Create one from the “Create link” tab.</p>";
        return;
      }
      list.innerHTML = data.requests.map((r) => {
        const cls = ["status-open", "status-paid", "status-cancelled"][r.status];
        return `<div class="card">
          <div><b>${r.amountDisplay} tUSD8</b> → ${short(r.payee)} · <span class="${cls}">${r.statusLabel}</span></div>
          <div class="muted">ID ${short(r.id)} · created by ${short(r.creator)} · payer ${r.payer === ethers.ZeroAddress ? "anyone" : short(r.payer)}</div>
          <div><a href="#/pay/${r.id}" data-pay="${r.id}">Open to pay</a></div>
        </div>`;
      }).join("");
      list.querySelectorAll("[data-pay]").forEach((a) =>
        a.addEventListener("click", () => {
          switchTab("pay");
          $("payId").value = a.dataset.pay;
          loadRequest();
        })
      );
    } catch (e) {
      list.innerHTML = "❌ " + e.message;
    }
  });

  // ---- agent console ----------------------------------------------------
  $("parseBtn").addEventListener("click", async () => {
    try {
      const res = await api("/api/agent/parse", { method: "POST", body: JSON.stringify({ text: $("agentText").value }) });
      setResult("agentResult", JSON.stringify(res, null, 2));
    } catch (e) {
      setResult("agentResult", "❌ " + e.message);
    }
  });

  $("invoiceBtn").addEventListener("click", async () => {
    const btn = $("invoiceBtn");
    btn.disabled = true;
    try {
      const res = await api("/api/agent/invoice", { method: "POST", body: JSON.stringify({ text: $("agentText").value }) });
      setResult(
        "agentResult",
        `✅ Invoice created on-chain\nID: ${res.id}\nPayee: ${res.payee}\nAmount: ${(Number(res.amount) / 1e6).toString()} tUSD8\n` +
        `Memo: ${res.memo || "(none)"}\nLink: ${shareBase()}${location.pathname}#/pay/${res.id}\nTx: ${txLink(res.txHash)}`
      );
    } catch (e) {
      setResult("agentResult", "❌ " + e.message);
    } finally {
      btn.disabled = false;
    }
  });

  $("fundBudgetBtn").addEventListener("click", async () => {
    if (!needWallet()) return;
    try {
      const agent = $("budgetAgent").value.trim();
      const amount = $("budgetAmount").value.trim();
      const cap = $("budgetCap").value.trim();
      const hours = Number($("budgetHours").value || 24);
      if (!ethers.isAddress(agent)) throw new Error("agent must be an address");
      const expiry = Math.floor(Date.now() / 1000) + hours * 3600;
      const tx = await token.approve(config.payLink, units(amount), { type: 0 });
      await tx.wait();
      const tx2 = await link.fundAgentBudget(agent, units(amount), units(cap), expiry, { type: 0 });
      const rc = await tx2.wait();
      setResult("budgetResult", `✅ Agent budget funded: ${amount} tUSD8 for ${short(agent)}, cap ${cap} per payment, ${hours}h.\nTx: ${txLink(rc.hash)}`);
    } catch (e) {
      setResult("budgetResult", "❌ " + (e.reason || e.message));
    }
  });

  $("revokeBudgetBtn").addEventListener("click", async () => {
    if (!needWallet()) return;
    try {
      const agent = $("budgetAgent").value.trim();
      if (!ethers.isAddress(agent)) throw new Error("agent must be an address");
      const tx = await link.revokeAgentBudget(agent, { type: 0 });
      const rc = await tx.wait();
      setResult("budgetResult", `✅ Agent budget revoked, remainder refunded.\nTx: ${txLink(rc.hash)}`);
    } catch (e) {
      setResult("budgetResult", "❌ " + (e.reason || e.message));
    }
  });

  $("agentPayBtn").addEventListener("click", async () => {
    try {
      const res = await api("/api/agent/pay", {
        method: "POST",
        body: JSON.stringify({
          id: $("agentPayId").value.trim(),
          owner: $("agentPayOwner").value.trim(),
          agent: $("agentPayAgent").value.trim(),
        }),
      });
      setResult("agentPayResult", `✅ Agent payment executed.\nTx: ${txLink(res.txHash)}`);
    } catch (e) {
      setResult("agentPayResult", "❌ " + e.message);
    }
  });

  init();
})();
