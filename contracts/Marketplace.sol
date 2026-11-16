// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title Marketplace
 * @notice Decentralized second-hand marketplace with ETH escrow and neutral dispute arbitration.
 * @dev Enforces Checks-Effects-Interactions (CEI), custom errors, monotonic state transitions,
 *      and a mutex reentrancy lock on all ETH-transferring functions.
 */
contract Marketplace {
    enum ItemStatus {
        LISTED,
        IN_ESCROW,
        COMPLETED,
        REFUNDED,
        CANCELLED,
        DISPUTED
    }

    struct Item {
        address payable seller;
        address payable buyer;
        uint256 price;
        bytes32 descriptionHash;
        ItemStatus status;
    }

    mapping(uint256 => Item) public items;
    uint256 public nextItemId;
    address public arbitrator;

    // Mutex lock states for reentrancy protection
    uint256 private constant _NOT_ENTERED = 1;
    uint256 private constant _ENTERED = 2;
    uint256 private _reentrancyStatus;

    // --- Custom Errors ---
    error ZeroAddressArbitrator();
    error InvalidItemId(uint256 itemId);
    error InvalidPrice();
    error EmptyDescriptionHash();
    error ArbitratorConflictOfInterest();
    error SellerCannotBuyOwnItem();
    error IncorrectPaymentAmount(uint256 expected, uint256 actual);
    error UnauthorizedCaller();
    error InvalidItemStatus(ItemStatus current, ItemStatus expected);
    error EthTransferFailed();
    error ReentrancyGuardReentrantCall();
    error DirectEthNotAccepted();

    // --- Events ---
    event ItemListed(
        uint256 indexed itemId,
        address indexed seller,
        uint256 price,
        bytes32 descriptionHash
    );
    event ItemPurchased(
        uint256 indexed itemId,
        address indexed buyer,
        uint256 price
    );
    event ReceiptConfirmed(
        uint256 indexed itemId,
        address indexed buyer,
        address indexed seller,
        uint256 amount
    );
    event DisputeOpened(
        uint256 indexed itemId,
        address indexed openedBy
    );
    event DisputeResolved(
        uint256 indexed itemId,
        address indexed arbitrator,
        bool releasedToSeller,
        address indexed recipient,
        uint256 amount
    );
    event ListingCancelled(
        uint256 indexed itemId,
        address indexed seller
    );

    // --- Modifiers ---
    modifier nonReentrant() {
        if (_reentrancyStatus == _ENTERED) {
            revert ReentrancyGuardReentrantCall();
        }
        _reentrancyStatus = _ENTERED;
        _;
        _reentrancyStatus = _NOT_ENTERED;
    }

    modifier validItem(uint256 itemId) {
        if (itemId >= nextItemId) {
            revert InvalidItemId(itemId);
        }
        _;
    }

    /**
     * @param _arbitrator Address authorized to resolve disputed escrows.
     */
    constructor(address _arbitrator) {
        if (_arbitrator == address(0)) {
            revert ZeroAddressArbitrator();
        }
        arbitrator = _arbitrator;
        _reentrancyStatus = _NOT_ENTERED;
    }

    /**
     * @notice Lists a new item for sale.
     * @param price Item price in wei (must be > 0).
     * @param descriptionHash Keccak-256 hash of off-chain item metadata (must be != 0).
     * @return itemId Newly assigned sequential item ID.
     */
    function listItem(
        uint256 price,
        bytes32 descriptionHash
    ) external returns (uint256 itemId) {
        if (msg.sender == arbitrator) {
            revert ArbitratorConflictOfInterest();
        }
        if (price == 0) {
            revert InvalidPrice();
        }
        if (descriptionHash == bytes32(0)) {
            revert EmptyDescriptionHash();
        }

        itemId = nextItemId++;

        items[itemId] = Item({
            seller: payable(msg.sender),
            buyer: payable(address(0)),
            price: price,
            descriptionHash: descriptionHash,
            status: ItemStatus.LISTED
        });

        emit ItemListed(itemId, msg.sender, price, descriptionHash);
    }

    /**
     * @notice Purchases a listed item and locks the exact payment in escrow.
     * @param itemId ID of the item to purchase.
     */
    function buyItem(uint256 itemId) external payable nonReentrant validItem(itemId) {
        Item storage item = items[itemId];

        if (item.status != ItemStatus.LISTED) {
            revert InvalidItemStatus(item.status, ItemStatus.LISTED);
        }
        if (msg.sender == arbitrator) {
            revert ArbitratorConflictOfInterest();
        }
        if (msg.sender == item.seller) {
            revert SellerCannotBuyOwnItem();
        }
        if (msg.value != item.price) {
            revert IncorrectPaymentAmount(item.price, msg.value);
        }

        // Effects
        item.buyer = payable(msg.sender);
        item.status = ItemStatus.IN_ESCROW;

        emit ItemPurchased(itemId, msg.sender, msg.value);
    }

    /**
     * @notice Confirms item receipt by the buyer and releases escrowed ETH to the seller.
     * @param itemId ID of the escrowed item.
     */
    function confirmReceipt(uint256 itemId) external nonReentrant validItem(itemId) {
        Item storage item = items[itemId];

        if (msg.sender != item.buyer) {
            revert UnauthorizedCaller();
        }
        if (item.status != ItemStatus.IN_ESCROW) {
            revert InvalidItemStatus(item.status, ItemStatus.IN_ESCROW);
        }

        // Effects (before external ETH transfer)
        item.status = ItemStatus.COMPLETED;
        uint256 amount = item.price;
        address payable seller = item.seller;

        emit ReceiptConfirmed(itemId, msg.sender, seller, amount);

        // Interaction
        (bool success, ) = seller.call{value: amount}("");
        if (!success) {
            revert EthTransferFailed();
        }
    }

    /**
     * @notice Freezes an active escrow so the arbitrator can adjudicate a dispute.
     * @param itemId ID of the escrowed item.
     */
    function openDispute(uint256 itemId) external validItem(itemId) {
        Item storage item = items[itemId];

        if (msg.sender != item.buyer && msg.sender != item.seller) {
            revert UnauthorizedCaller();
        }
        if (item.status != ItemStatus.IN_ESCROW) {
            revert InvalidItemStatus(item.status, ItemStatus.IN_ESCROW);
        }

        // Effects
        item.status = ItemStatus.DISPUTED;

        emit DisputeOpened(itemId, msg.sender);
    }

    /**
     * @notice Resolves a disputed item by either paying the seller or refunding the buyer.
     * @param itemId ID of the disputed item.
     * @param releaseToSeller True to release funds to seller (COMPLETED); false to refund buyer (REFUNDED).
     */
    function resolveDispute(
        uint256 itemId,
        bool releaseToSeller
    ) external nonReentrant validItem(itemId) {
        if (msg.sender != arbitrator) {
            revert UnauthorizedCaller();
        }

        Item storage item = items[itemId];

        if (item.status != ItemStatus.DISPUTED) {
            revert InvalidItemStatus(item.status, ItemStatus.DISPUTED);
        }

        // Effects (before external ETH transfer)
        uint256 amount = item.price;
        address payable recipient;

        if (releaseToSeller) {
            item.status = ItemStatus.COMPLETED;
            recipient = item.seller;
        } else {
            item.status = ItemStatus.REFUNDED;
            recipient = item.buyer;
        }

        emit DisputeResolved(itemId, msg.sender, releaseToSeller, recipient, amount);

        // Interaction
        (bool success, ) = recipient.call{value: amount}("");
        if (!success) {
            revert EthTransferFailed();
        }
    }

    /**
     * @notice Cancels an active listing before any buyer purchases it.
     * @param itemId ID of the listed item.
     */
    function cancelListing(uint256 itemId) external validItem(itemId) {
        Item storage item = items[itemId];

        if (msg.sender != item.seller) {
            revert UnauthorizedCaller();
        }
        if (item.status != ItemStatus.LISTED) {
            revert InvalidItemStatus(item.status, ItemStatus.LISTED);
        }

        // Effects
        item.status = ItemStatus.CANCELLED;

        emit ListingCancelled(itemId, msg.sender);
    }

    /**
     * @notice Fetches full details of a valid item while preserving historical records.
     * @param itemId ID of the item to query.
     * @return Item struct containing seller, buyer, price, descriptionHash, and status.
     */
    function getItem(uint256 itemId) external view validItem(itemId) returns (Item memory) {
        return items[itemId];
    }

    receive() external payable {
        revert DirectEthNotAccepted();
    }

    fallback() external payable {
        revert DirectEthNotAccepted();
    }
}
