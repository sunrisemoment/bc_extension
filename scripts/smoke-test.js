const core = require("../src/core.js");

async function main() {
  const testHash =
    "00891ef79e0d01fe7f04666a61f587f6bdde2d752caea95d885ffa25e1b612c1";
  const testSalt =
    "0000000000000000000301e2801a9a9598bfb114e574a91a887f2132f33047e6";

  const crashValue = await core.calculateCrashValue(testHash, testSalt);
  const history = await core.generateHistory(testHash, testSalt, 10);

  console.log(
    JSON.stringify(
      {
        crashValue,
        firstHistoryValue: history[0].crashValue,
        latestHistoryValue: history[history.length - 1].crashValue,
        count: history.length,
      },
      null,
      2
    )
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
