if (process.env.FUNDING_ROTATOR_LIVE_DATA !== "1") {
  console.error(
    "Public market smoke test disabled. Set FUNDING_ROTATOR_LIVE_DATA=1 to opt in.",
  );
  process.exit(2);
}
const { scan, exchanges } = await import("../src/index.js");
const { markets, unavailable } = await scan({ symbols: ["BTC"] });
console.log(
  JSON.stringify({ available: markets.map((m) => m.exchange), unavailable }),
);
if (markets.length !== exchanges.length) process.exitCode = 1;
