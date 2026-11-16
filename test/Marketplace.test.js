const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("Marketplace Escrow & Arbitration", function () {
  let marketplace;
  let arbitrator, seller, buyer, otherBuyer, outsider;

  const ITEM_PRICE = ethers.parseEther("1.5");
  const DESC_HASH = ethers.id("ThinkPad X1 Carbon Gen 11 - Mint Condition");

  // Enum mapping matching Marketplace.sol
  const Status = {
    LISTED: 0n,
    IN_ESCROW: 1n,
    COMPLETED: 2n,
    REFUNDED: 3n,
    CANCELLED: 4n,
    DISPUTED: 5n,
  };

  beforeEach(async function () {
    [arbitrator, seller, buyer, otherBuyer, outsider] = await ethers.getSigners();
    const Marketplace = await ethers.getContractFactory("Marketplace");
    marketplace = await Marketplace.deploy(arbitrator.address);
    await marketplace.waitForDeployment();
  });

  // =========================================================================
  // REQUIRED SCENARIOS (1 - 10)
  // =========================================================================

  it("1. Happy path: list -> buy -> confirm -> seller paid & history preserved", async function () {
    await expect(marketplace.connect(seller).listItem(ITEM_PRICE, DESC_HASH))
      .to.emit(marketplace, "ItemListed")
      .withArgs(0, seller.address, ITEM_PRICE, DESC_HASH);

    await expect(marketplace.connect(buyer).buyItem(0, { value: ITEM_PRICE }))
      .to.emit(marketplace, "ItemPurchased")
      .withArgs(0, buyer.address, ITEM_PRICE);

    let item = await marketplace.getItem(0);
    expect(item.status).to.equal(Status.IN_ESCROW);
    expect(item.buyer).to.equal(buyer.address);

    await expect(
      marketplace.connect(buyer).confirmReceipt(0)
    ).to.changeEtherBalances([marketplace, seller], [-ITEM_PRICE, ITEM_PRICE]);

    item = await marketplace.getItem(0);
    expect(item.status).to.equal(Status.COMPLETED);
    expect(item.seller).to.equal(seller.address);
    expect(item.price).to.equal(ITEM_PRICE);
  });

  it("2. Unauthorized cancel: non-seller calls cancelListing -> revert", async function () {
    await marketplace.connect(seller).listItem(ITEM_PRICE, DESC_HASH);

    await expect(
      marketplace.connect(outsider).cancelListing(0)
    ).to.be.revertedWithCustomError(marketplace, "UnauthorizedCaller");

    // Valid seller cancel works and transitions to CANCELLED
    await expect(marketplace.connect(seller).cancelListing(0))
      .to.emit(marketplace, "ListingCancelled")
      .withArgs(0, seller.address);

    const item = await marketplace.getItem(0);
    expect(item.status).to.equal(Status.CANCELLED);
  });

  it("3. Double buy: second buyer calls buyItem -> revert", async function () {
    await marketplace.connect(seller).listItem(ITEM_PRICE, DESC_HASH);
    await marketplace.connect(buyer).buyItem(0, { value: ITEM_PRICE });

    await expect(
      marketplace.connect(otherBuyer).buyItem(0, { value: ITEM_PRICE })
    ).to.be.revertedWithCustomError(marketplace, "InvalidItemStatus");
  });

  it("4. Double confirm: buyer calls confirmReceipt twice -> revert", async function () {
    await marketplace.connect(seller).listItem(ITEM_PRICE, DESC_HASH);
    await marketplace.connect(buyer).buyItem(0, { value: ITEM_PRICE });
    await marketplace.connect(buyer).confirmReceipt(0);

    await expect(
      marketplace.connect(buyer).confirmReceipt(0)
    ).to.be.revertedWithCustomError(marketplace, "InvalidItemStatus");
  });

  it("5. Dispute path: buy -> open dispute -> arbitrator refunds buyer", async function () {
    await marketplace.connect(seller).listItem(ITEM_PRICE, DESC_HASH);
    await marketplace.connect(buyer).buyItem(0, { value: ITEM_PRICE });

    await expect(marketplace.connect(buyer).openDispute(0))
      .to.emit(marketplace, "DisputeOpened")
      .withArgs(0, buyer.address);

    await expect(
      marketplace.connect(arbitrator).resolveDispute(0, false)
    ).to.changeEtherBalances([marketplace, buyer], [-ITEM_PRICE, ITEM_PRICE]);

    const item = await marketplace.getItem(0);
    expect(item.status).to.equal(Status.REFUNDED);
  });

  it("6. Dispute path: buy -> open dispute -> arbitrator releases to seller", async function () {
    await marketplace.connect(seller).listItem(ITEM_PRICE, DESC_HASH);
    await marketplace.connect(buyer).buyItem(0, { value: ITEM_PRICE });

    // Seller can also initiate dispute
    await expect(marketplace.connect(seller).openDispute(0))
      .to.emit(marketplace, "DisputeOpened")
      .withArgs(0, seller.address);

    await expect(
      marketplace.connect(arbitrator).resolveDispute(0, true)
    )
      .to.emit(marketplace, "DisputeResolved")
      .withArgs(0, arbitrator.address, true, seller.address, ITEM_PRICE);

    const item = await marketplace.getItem(0);
    expect(item.status).to.equal(Status.COMPLETED);
  });

  it("7. Invalid item ID -> explicit revert across all functions", async function () {
    await expect(marketplace.getItem(0)).to.be.revertedWithCustomError(
      marketplace,
      "InvalidItemId"
    );
    await expect(
      marketplace.connect(buyer).buyItem(99, { value: ITEM_PRICE })
    ).to.be.revertedWithCustomError(marketplace, "InvalidItemId");
    await expect(
      marketplace.connect(seller).cancelListing(0)
    ).to.be.revertedWithCustomError(marketplace, "InvalidItemId");
    await expect(
      marketplace.connect(buyer).confirmReceipt(0)
    ).to.be.revertedWithCustomError(marketplace, "InvalidItemId");
    await expect(
      marketplace.connect(buyer).openDispute(0)
    ).to.be.revertedWithCustomError(marketplace, "InvalidItemId");
    await expect(
      marketplace.connect(arbitrator).resolveDispute(0, true)
    ).to.be.revertedWithCustomError(marketplace, "InvalidItemId");
  });

  it("8. Zero price / wrong payment -> revert", async function () {
    await expect(
      marketplace.connect(seller).listItem(0, DESC_HASH)
    ).to.be.revertedWithCustomError(marketplace, "InvalidPrice");

    await marketplace.connect(seller).listItem(ITEM_PRICE, DESC_HASH);

    // Underpayment
    await expect(
      marketplace.connect(buyer).buyItem(0, { value: ITEM_PRICE - 1n })
    ).to.be.revertedWithCustomError(marketplace, "IncorrectPaymentAmount");

    // Overpayment
    await expect(
      marketplace.connect(buyer).buyItem(0, { value: ITEM_PRICE + 1n })
    ).to.be.revertedWithCustomError(marketplace, "IncorrectPaymentAmount");
  });

  it("9. Seller tries to buy own item -> revert", async function () {
    await marketplace.connect(seller).listItem(ITEM_PRICE, DESC_HASH);

    await expect(
      marketplace.connect(seller).buyItem(0, { value: ITEM_PRICE })
    ).to.be.revertedWithCustomError(marketplace, "SellerCannotBuyOwnItem");
  });

  it("10. Non-arbitrator resolves dispute -> revert", async function () {
    await marketplace.connect(seller).listItem(ITEM_PRICE, DESC_HASH);
    await marketplace.connect(buyer).buyItem(0, { value: ITEM_PRICE });
    await marketplace.connect(buyer).openDispute(0);

    await expect(
      marketplace.connect(buyer).resolveDispute(0, false)
    ).to.be.revertedWithCustomError(marketplace, "UnauthorizedCaller");

    await expect(
      marketplace.connect(seller).resolveDispute(0, true)
    ).to.be.revertedWithCustomError(marketplace, "UnauthorizedCaller");
  });

  // =========================================================================
  // ADDITIONAL EDGE CASES & SECURITY TESTS (11 - 21)
  // =========================================================================

  it("11. Constructor rejects zero-address arbitrator", async function () {
    const Marketplace = await ethers.getContractFactory("Marketplace");
    await expect(
      Marketplace.deploy(ethers.ZeroAddress)
    ).to.be.revertedWithCustomError(marketplace, "ZeroAddressArbitrator");
  });

  it("12. Rejects empty descriptionHash (bytes32(0))", async function () {
    await expect(
      marketplace.connect(seller).listItem(ITEM_PRICE, ethers.ZeroHash)
    ).to.be.revertedWithCustomError(marketplace, "EmptyDescriptionHash");
  });

  it("13. Prevents arbitrator conflict of interest (cannot list or buy)", async function () {
    await expect(
      marketplace.connect(arbitrator).listItem(ITEM_PRICE, DESC_HASH)
    ).to.be.revertedWithCustomError(marketplace, "ArbitratorConflictOfInterest");

    await marketplace.connect(seller).listItem(ITEM_PRICE, DESC_HASH);
    await expect(
      marketplace.connect(arbitrator).buyItem(0, { value: ITEM_PRICE })
    ).to.be.revertedWithCustomError(marketplace, "ArbitratorConflictOfInterest");
  });

  it("14. Rejects unauthorized third party calling openDispute", async function () {
    await marketplace.connect(seller).listItem(ITEM_PRICE, DESC_HASH);
    await marketplace.connect(buyer).buyItem(0, { value: ITEM_PRICE });

    await expect(
      marketplace.connect(outsider).openDispute(0)
    ).to.be.revertedWithCustomError(marketplace, "UnauthorizedCaller");
  });

  it("15. Rejects openDispute unless item is IN_ESCROW", async function () {
    await marketplace.connect(seller).listItem(ITEM_PRICE, DESC_HASH);

    // Cannot dispute while LISTED
    await expect(
      marketplace.connect(seller).openDispute(0)
    ).to.be.revertedWithCustomError(marketplace, "InvalidItemStatus");

    await marketplace.connect(buyer).buyItem(0, { value: ITEM_PRICE });
    await marketplace.connect(buyer).openDispute(0);

    // Cannot open dispute twice
    await expect(
      marketplace.connect(seller).openDispute(0)
    ).to.be.revertedWithCustomError(marketplace, "InvalidItemStatus");
  });

  it("16. Seller cannot cancel listing once item is IN_ESCROW", async function () {
    await marketplace.connect(seller).listItem(ITEM_PRICE, DESC_HASH);
    await marketplace.connect(buyer).buyItem(0, { value: ITEM_PRICE });

    await expect(
      marketplace.connect(seller).cancelListing(0)
    ).to.be.revertedWithCustomError(marketplace, "InvalidItemStatus");
  });

  it("17. Buyer cannot confirmReceipt while item is DISPUTED", async function () {
    await marketplace.connect(seller).listItem(ITEM_PRICE, DESC_HASH);
    await marketplace.connect(buyer).buyItem(0, { value: ITEM_PRICE });
    await marketplace.connect(seller).openDispute(0);

    await expect(
      marketplace.connect(buyer).confirmReceipt(0)
    ).to.be.revertedWithCustomError(marketplace, "InvalidItemStatus");
  });

  it("18. Arbitrator cannot resolve an undisputed IN_ESCROW item", async function () {
    await marketplace.connect(seller).listItem(ITEM_PRICE, DESC_HASH);
    await marketplace.connect(buyer).buyItem(0, { value: ITEM_PRICE });

    await expect(
      marketplace.connect(arbitrator).resolveDispute(0, true)
    ).to.be.revertedWithCustomError(marketplace, "InvalidItemStatus");
  });

  it("19. Terminal state immutability: cannot double-resolve or flip COMPLETED <-> REFUNDED", async function () {
    await marketplace.connect(seller).listItem(ITEM_PRICE, DESC_HASH);
    await marketplace.connect(buyer).buyItem(0, { value: ITEM_PRICE });
    await marketplace.connect(buyer).openDispute(0);
    await marketplace.connect(arbitrator).resolveDispute(0, true);

    await expect(
      marketplace.connect(arbitrator).resolveDispute(0, false)
    ).to.be.revertedWithCustomError(marketplace, "InvalidItemStatus");
  });

  it("20. Reentrancy resistance & multi-item escrow isolation", async function () {
    const AttackerFactory = await ethers.getContractFactory("ReentrantAttacker");
    const attacker = await AttackerFactory.deploy(await marketplace.getAddress());
    await attacker.waitForDeployment();

    // Legitimate item 0 funded with 2 ETH
    const safePrice = ethers.parseEther("2.0");
    await marketplace.connect(seller).listItem(safePrice, DESC_HASH);
    await marketplace.connect(otherBuyer).buyItem(0, { value: safePrice });

    // Malicious seller lists item 1 for 1 ETH
    const attackPrice = ethers.parseEther("1.0");
    await attacker.listAsMaliciousSeller(attackPrice, DESC_HASH);
    await marketplace.connect(buyer).buyItem(1, { value: attackPrice });

    // Enable reentrancy callback and confirm receipt on item 1
    await attacker.setAttackMode(true);
    await marketplace.connect(buyer).confirmReceipt(1);

    // Attacker only received its 1 ETH; legitimate 2 ETH escrow for item 0 is untouched
    expect(await ethers.provider.getBalance(await attacker.getAddress())).to.equal(attackPrice);
    expect(await ethers.provider.getBalance(await marketplace.getAddress())).to.equal(safePrice);
  });

  it("21. Direct ETH transfers to contract revert", async function () {
    await expect(
      buyer.sendTransaction({
        to: await marketplace.getAddress(),
        value: ethers.parseEther("0.1"),
      })
    ).to.be.revertedWithCustomError(marketplace, "DirectEthNotAccepted");
  });

  it("22. Emits all six lifecycle events with exact indexed arguments", async function () {
    // ItemListed
    await expect(marketplace.connect(seller).listItem(ITEM_PRICE, DESC_HASH))
      .to.emit(marketplace, "ItemListed")
      .withArgs(0, seller.address, ITEM_PRICE, DESC_HASH);

    // ItemPurchased
    await expect(marketplace.connect(buyer).buyItem(0, { value: ITEM_PRICE }))
      .to.emit(marketplace, "ItemPurchased")
      .withArgs(0, buyer.address, ITEM_PRICE);

    // DisputeOpened
    await expect(marketplace.connect(buyer).openDispute(0))
      .to.emit(marketplace, "DisputeOpened")
      .withArgs(0, buyer.address);

    // DisputeResolved (refund to buyer)
    await expect(marketplace.connect(arbitrator).resolveDispute(0, false))
      .to.emit(marketplace, "DisputeResolved")
      .withArgs(0, arbitrator.address, false, buyer.address, ITEM_PRICE);

    // ReceiptConfirmed on a second item
    await marketplace.connect(seller).listItem(ITEM_PRICE, DESC_HASH);
    await marketplace.connect(buyer).buyItem(1, { value: ITEM_PRICE });
    await expect(marketplace.connect(buyer).confirmReceipt(1))
      .to.emit(marketplace, "ReceiptConfirmed")
      .withArgs(1, buyer.address, seller.address, ITEM_PRICE);

    // ListingCancelled on a third item
    await marketplace.connect(seller).listItem(ITEM_PRICE, DESC_HASH);
    await expect(marketplace.connect(seller).cancelListing(2))
      .to.emit(marketplace, "ListingCancelled")
      .withArgs(2, seller.address);
  });
});
