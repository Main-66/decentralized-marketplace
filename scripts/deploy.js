const hre = require("hardhat");

async function main() {
  const [deployer, defaultArbitrator] = await hre.ethers.getSigners();
  const arbitratorAddress = process.env.ARBITRATOR_ADDRESS || defaultArbitrator.address;

  console.log("Deploying Marketplace with deployer:", deployer.address);
  console.log("Assigned Arbitrator:", arbitratorAddress);

  const Marketplace = await hre.ethers.getContractFactory("Marketplace");
  const marketplace = await Marketplace.deploy(arbitratorAddress);
  await marketplace.waitForDeployment();

  console.log("Marketplace deployed to:", await marketplace.getAddress());
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
