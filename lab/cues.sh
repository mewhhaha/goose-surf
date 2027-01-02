node examples/node_modules/playwright-core/cli.js install --with-deps chromium --only-shell >/dev/null 2>&1
export CHROMIUM=$(find ~/.cache/ms-playwright -name chrome-headless-shell -type f | head -1); echo "$CHROMIUM"
for i in 1 2 3; do node test/playwright-features.mjs --chromium cuesOverVideo timedTextEvents mediaTrackLifecycle 2>&1 | tail -12; done
sed "s/  if (!reference) near(await seen(red)/  await new Promise(r => setTimeout(r, 1500)); near(await seen(red)/" -i test/media-contracts.mjs
echo waiting; node test/playwright-features.mjs --chromium cuesOverVideo 2>&1 | tail -6
