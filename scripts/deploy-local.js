// Deploy Marketplace to an already-running JSON-RPC node without Hardhat's child-process runner.
// Usage: node scripts/deploy-local.js [rpcUrl]
const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");

async function main() {
  const rpcUrl = process.argv[2] || "http://127.0.0.1:8545";
  const artifactPath = path.join(
    __dirname,
    "..",
    "artifacts",
    "contracts",
    "Marketplace.sol",
    "Marketplace.json"
  );
  const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf8"));

  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const accounts = await provider.listAccounts();
  if (accounts.length === 0) throw new Error("no accounts available on " + rpcUrl);

  const deployer = accounts[0];
  const arbitrator = process.env.ARBITRATOR_ADDRESS || (accounts[1] || accounts[0]).address;

  const network = await provider.getNetwork();
  console.log("RPC:        ", rpcUrl, `(chainId ${network.chainId})`);
  console.log("Deployer:   ", deployer.address);
  console.log("Arbitrator: ", arbitrator);

  const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, deployer);
  const contract = await factory.deploy(arbitrator);
  await contract.waitForDeployment();

  const address = await contract.getAddress();
  console.log("Marketplace:", address);
  console.log("nextItemId: ", (await contract.nextItemId()).toString());
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
