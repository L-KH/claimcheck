// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

// Local EVM fixtures. Production uses the existing identity and payment token contracts.
contract LocalAgentID {
    mapping(address => uint256) public balanceOf;
    constructor(address holder) { balanceOf[holder] = 1; }
}

contract LocalDollar {
    string public constant symbol = "tUSD";
    uint8 public constant decimals = 18;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);
    constructor(address holder) {
        balanceOf[holder] = 1_000_000 ether;
        emit Transfer(address(0), holder, balanceOf[holder]);
    }
    function approve(address spender, uint256 value) external returns (bool) {
        allowance[msg.sender][spender] = value;
        emit Approval(msg.sender, spender, value);
        return true;
    }
    function transferFrom(address from, address to, uint256 value) external returns (bool) {
        allowance[from][msg.sender] -= value;
        balanceOf[from] -= value;
        balanceOf[to] += value;
        emit Transfer(from, to, value);
        return true;
    }
}
