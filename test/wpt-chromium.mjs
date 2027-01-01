// How test/wpt-suite.mjs --chromium --wpt-fixtures starts Chromium. The list replaces
// Puppeteer's own one, which turns features off, so that the summary of a run has all of it.
// The second half is what wptrunner gives Chrome at the pin
// (tools/wptrunner/wptrunner/browsers/chrome.py), without the switches for extensions,
// installed apps and experimental features. Mojo's test interfaces need files that only
// a Chromium build has.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Chrome's Local Network Access tests tell "local" from "public" by these ports.
export const SPACES = { 'http-local': [8003], 'http-public': [8004], 'https-local': [8447], 'https-public': [8448] };

export function chromiumArgs(checkout, { pac, experimental } = {}) {
  const pins = readFileSync(join(checkout, 'tools/wptrunner/wptrunner/browsers/chrome_spki_certs.py'), 'utf8')
    .match(/(?<=')[\w+/]{43}=(?=')/g);
  if (pins?.length !== 2) throw new Error('Unexpected certificate digests in chrome_spki_certs.py');
  return [
    '--headless', '--mute-audio', '--no-first-run', '--password-store=basic', '--use-mock-keychain',
    '--force-color-profile=srgb', '--allow-pre-commit-input', '--test-type=webdriver',
    ...['background-networking', 'background-timer-throttling', 'backgrounding-occluded-windows', 'breakpad',
      'client-side-phishing-detection', 'default-apps', 'hang-monitor', 'ipc-flooding-protection', 'popup-blocking',
      'prompt-on-repost', 'renderer-backgrounding', 'sync'].map(name => '--disable-' + name),

    // Only this certificate and the one for signed exchanges are let through, in workers too.
    '--ignore-certificate-errors-spki-list=' + pins.join(),
    // Every name of WPT is this machine and no other name resolves, apart from those that
    // WebRTC makes up for the addresses of this machine.
    '--host-resolver-rules=' + ['MAP nonexistent.*.test ^NOTFOUND', 'MAP *.test 127.0.0.1', 'MAP *.test. 127.0.0.1',
      'EXCLUDE localhost', 'EXCLUDE *.localhost', 'EXCLUDE 127.*', 'EXCLUDE [::1]', 'EXCLUDE *.local', 'MAP * ^NOTFOUND'].join(', '),
    ...(pac ? ['--proxy-pac-url=http://web-platform.test:8000' + pac] : []),
    '--ip-address-space-overrides=' + Object.entries(SPACES)
      .flatMap(([name, ports]) => ports.map(port => `127.0.0.1:${port}=${name.split('-')[1]}`)).join(),
    '--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    '--use-fake-ui-for-fedcm', '--auto-grant-email-verification-permission-for-testing', '--short-reporting-delay',
    '--webtransport-developer-mode', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
    '--enable-features=' + ['SecurePaymentConfirmationBrowser', 'GenericSensorExtraClasses', 'WebMachineLearningNeuralNetwork',
      'InstallOnDeviceSpeechRecognition', 'OnDeviceWebSpeechAvailable', 'OnDeviceWebSpeech', 'MediaStreamTrackWebSpeech',
      'WebSpeechRecognitionContext', 'EnableBoundSessionCredentialsSoftwareKeysForManualTesting',
      'DeviceBoundSessions:RefreshQuota/false/RequireOriginTrialTokens/false', 'DeviceBoundSessionsFederatedRegistration'].join(),
    '--disable-features=ScrollbarAnimations,CompressionDictionaryTransportRequireKnownRootCert',
    '--enable-blink-features=ViewTransitionLongCallbackTimeoutForTesting,NoFontAntialiasing',
    ...(experimental ? ['--enable-experimental-web-platform-features'] : []),
    'about:blank',
  ];
}
