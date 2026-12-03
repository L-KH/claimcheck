// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

interface IAgentID {
    function balanceOf(address account) external view returns (uint256);
}

interface ISettlementToken {
    function balanceOf(address account) external view returns (uint256);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @notice Agent ID holders purchase a specific merchant's immutable API response.
/// @dev No administrator, withdrawal, upgrade, or batch payment entry point.
contract Claimcheck {
    error InvalidMarket();
    error AgentIDRequired();
    error InvalidOrder();
    error AlreadySettled();
    error TransferFailed();

    struct Receipt {
        bytes32 resultHash;
        bytes32 claimHash;
        uint256 paidBlock;
    }

    IAgentID public immutable agentID;
    ISettlementToken public immutable token;
    address public immutable merchant;
    uint256 public immutable price;
    mapping(address buyer => mapping(bytes32 orderId => Receipt)) public receipts;

    event Settled(address indexed buyer, bytes32 indexed orderId, bytes32 resultHash, bytes32 claimHash);

    constructor(address idContract, address paymentToken, address recipient, uint256 unitPrice) {
        if (idContract.code.length == 0 || paymentToken.code.length == 0 ||
            recipient == address(0) || recipient == address(this) || unitPrice == 0) revert InvalidMarket();
        agentID = IAgentID(idContract);
        token = ISettlementToken(paymentToken);
        merchant = recipient;
        price = unitPrice;
    }

    function settle(bytes32 orderId, bytes32 resultHash, bytes32 claimHash) external {
        if (receipts[msg.sender][orderId].paidBlock != 0) revert AlreadySettled();
        if (orderId == 0 || resultHash == 0 || claimHash == 0 || msg.sender == merchant) revert InvalidOrder();
        if (agentID.balanceOf(msg.sender) == 0) revert AgentIDRequired();

        receipts[msg.sender][orderId] = Receipt(resultHash, claimHash, block.number);
        uint256 previous = token.balanceOf(merchant);
        if (!token.transferFrom(msg.sender, merchant, price)) revert TransferFailed();
        if (token.balanceOf(merchant) != previous + price) revert TransferFailed();
        emit Settled(msg.sender, orderId, resultHash, claimHash);
    }
}
