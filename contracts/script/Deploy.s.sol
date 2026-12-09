// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "../src/PayLink.sol";
import "./MockUSD8.sol";

/// @notice Deployment helper used by the Node deploy script (solc output)
///         and by Foundry, if available. Deploys PayLink against the
///         tUSD8 address on Aevum testnet (44005).
///         tUSD8: 0x456569838f1d43009A91ebA4263147Afd7233483
contract DeployPayLink {
    function run() external returns (address) {
        PayLink link = new PayLink(0x456569838f1d43009A91ebA4263147Afd7233483);
        return address(link);
    }
}
