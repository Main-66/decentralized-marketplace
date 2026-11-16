// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IMarketplace {
    function listItem(uint256 price, bytes32 descriptionHash) external returns (uint256);
    function buyItem(uint256 itemId) external payable;
    function confirmReceipt(uint256 itemId) external;
    function openDispute(uint256 itemId) external;
}

contract ReentrantAttacker {
    IMarketplace public immutable marketplace;
    uint256 public targetItemId;
    bool public attackOnReceive;
    uint256 public reentryAttempts;

    constructor(address _marketplace) {
        marketplace = IMarketplace(_marketplace);
    }

    function listAsMaliciousSeller(uint256 price, bytes32 descHash) external returns (uint256) {
        targetItemId = marketplace.listItem(price, descHash);
        return targetItemId;
    }

    function setAttackMode(bool enabled) external {
        attackOnReceive = enabled;
    }

    receive() external payable {
        if (attackOnReceive && reentryAttempts < 2) {
            reentryAttempts++;
            // Attempt to re-enter confirmReceipt while receiving ETH
            try marketplace.confirmReceipt(targetItemId) {} catch {}
        }
    }
}
