# Decentralized Marketplace (ETH Escrow + Arbitration)

Solidity `Marketplace` contract implementing a peer-to-peer second-hand marketplace with an on-chain
escrow state machine, a neutral arbitrator for disputes, CEI ordering, custom errors, and a mutex
reentrancy lock.

## Layout

```
web3/
├── contracts/
│   ├── Marketplace.sol          # Escrow + arbitration state machine
│   └── test/
│       └── ReentrantAttacker.sol # Malicious contract used by the reentrancy test
├── scripts/deploy.js
├── test/Marketplace.test.js      # 22 scenarios (baseline + edge cases + events)
├── hardhat.config.js
└── package.json
```

## State machine

```
LISTED --buyItem(value == price)--> IN_ESCROW --confirmReceipt()--> COMPLETED (ETH -> seller)
LISTED --cancelListing()--> CANCELLED
IN_ESCROW --openDispute()--> DISPUTED --resolveDispute(true)--> COMPLETED (ETH -> seller)
DISPUTED --resolveDispute(false)--> REFUNDED (ETH -> buyer)
```

`COMPLETED`, `REFUNDED`, and `CANCELLED` are terminal: every transition function re-checks status, so
there are no outbound edges, no double payouts, and no `COMPLETED <-> REFUNDED` flips. Item records are
never deleted, so the full audit trail is preserved.

## Safety properties enforced

* `validItem(itemId)` (`itemId < nextItemId`) on every id-taking function, so the zero-value default of
  `mapping items` (which would read back as `ItemStatus.LISTED`) can never be exploited.
* Constructor rejects `address(0)` (`ZeroAddressArbitrator`); the arbitrator cannot `listItem` or
  `buyItem` (`ArbitratorConflictOfInterest`); sellers cannot buy their own item.
* Exact-payment escrow: `msg.value != price` reverts (`IncorrectPaymentAmount`).
* Checks-Effects-Interactions: status/buyer updates and events are written *before* the `.call` payout,
  plus a `nonReentrant` mutex on every ETH-moving function.
* `receive()`/`fallback()` revert with `DirectEthNotAccepted`, so ETH can only enter via `buyItem`.

## Commands

```bash
npm install
npx hardhat compile
npx hardhat test
npx hardhat run scripts/deploy.js --network localhost   # needs `npx hardhat node` running
```

Deployment picks the arbitrator from `ARBITRATOR_ADDRESS`, falling back to the second signer.

## Known trade-offs (v1 scope)

* **Push payments.** Payouts use direct `.call{value:...}`; a recipient whose `receive()` reverts blocks
  its own settlement. A pull pattern (`pendingWithdrawals` + `withdraw()`) removes that griefing vector
  in v2.
* **Escrow liveness.** If the buyer never confirms and neither party opens a dispute, funds stay locked.
  A v2 `escrowDeadline` lets the seller claim after N days.
* **Single arbitrator.** One EOA decides all disputes; a multi-sig or commit-reveal juror set is a v2
  hardening step.
