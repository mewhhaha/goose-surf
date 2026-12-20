// Timing-only diagnostic for the pinned test driver. Generate a sibling suite
// and instrument its temporary driver after the checked-in patches apply.
import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';

function onceOnly(source, find, replacement) {
  assert.equal(source.split(find).length, 2, find);
  return source.replace(find, () => replacement);
}

export function observeDriver(path) {
  let src = readFileSync(path,'utf8');
  const swap = (a,b) => { src = onceOnly(src,a,b); };
  // Collect the driver's existing lap times without activating WPT_PROFILE,
  // which would add a separate CDP command after navigation.
  swap('const prof = PROFILE ? { phases: {}, scrapeIters: 0 } : null;',
    "const prof = { phases:{}, scrapeIters:0, begin:Date.now() };");
  swap('  page.on("pageerror", onPageError);', [
    '  page.on("pageerror", onPageError);',
    '  const seenDom = () => { prof.domReadyMs ??= Date.now()-t0; };',
    '  const seenLoad = () => { prof.loadMs ??= Date.now()-t0; };',
    '  page.on("domcontentloaded",seenDom); page.on("load",seenLoad);',
  ].join('\n'));
  swap('    page.off("pageerror", onPageError);', [
    '    page.off("pageerror", onPageError);',
    '    page.off("domcontentloaded",seenDom); page.off("load",seenLoad);',
    '    prof.end = Date.now();',
  ].join('\n'));
  swap('await page.goto(url, { timeout: timeoutMs }).catch(() => { navigated = false; });',
    'await page.goto(url, { timeout: timeoutMs }).catch(e => { navigated = false; prof.navigationError = e?.name; });');
  swap('      const scrapeDeadline = t0 + timeoutMs;', [
    '      const scrapeDeadline = t0 + timeoutMs;',
    '      prof.remainingAtScrapeMs = scrapeDeadline-Date.now();',
  ].join('\n'));
  swap('  const inFlight = new Map();', [
    '  const inFlight = new Map();',
    '  const timings = { connections:[], cases:[], disconnects:[], closes:{} };',
  ].join('\n'));
  swap('      await connect();', [
    '      const begin = Date.now();',
    '      await connect();',
    '      timings.connections.push({laneId,begin,ms:Date.now()-begin});',
  ].join('\n'));
  swap('    while (true) {\n      const item = nextTest();',
    '    let previous = null;\n    while (true) {\n      const item = nextTest();');
  swap('      inFlight.set(laneTag, { testPath, idx, startedAt: t0, engine });', [
    '      const parallel = [...inFlight.values()].map(x=>x.idx);',
    '      inFlight.set(laneTag, { testPath, idx, startedAt: t0, engine });',
  ].join('\n'));
  swap('      results[idx] = {\n        test: testPath,', [
    '      timings.cases.push({laneId,idx,previous,parallel,path:testPath,begin:t0,ms,',
    '        actual:r.actual,assertions:r.subtests?.length,profile:r.profile});',
    '      previous = idx;',
    '      results[idx] = {',
    '        test: testPath,',
  ].join('\n'));
  swap('      await reconnect();\n          if (CONCURRENCY === 1)', '      await reconnect(); previous = null;\n          if (CONCURRENCY === 1)');
  swap('      await browser?.disconnect();\n    } catch {}\n  }\n\n  const lanes = [];', [
    '      const teardown = Date.now();',
    '      await browser?.disconnect();',
    '      timings.disconnects.push({laneId,ms:Date.now()-teardown});',
    '    } catch {}',
    '  }',
    '',
    '  const lanes = [];',
  ].join('\n'));
  if (src.includes('await runInPage(fresh,')) {
    swap('    await context.close();\n  }\n}\n\nasync function runInPage', [
      '    const started = Date.now();',
      '    await context.close();',
      '    closeTimes[testPath] = Date.now()-started;',
      '  }',
      '}',
      '',
      'async function runInPage',
    ].join('\n'));
  }
  swap('  await Promise.all(lanes);', [
    '  await Promise.all(lanes);',
    '  timings.closes=closeTimes;',
    '  writeFileSync(process.env.STAGE+"-driver.json",JSON.stringify(timings));',
  ].join('\n'));
  writeFileSync(path,'const closeTimes = {};\n'+src);
}

if (process.argv[1]?.endsWith('/observe-hashless.mjs')) {
  let src = readFileSync('test/wpt-suite.mjs','utf8');
  const swap = (a,b) => { src=onceOnly(src,a,b); };
  swap('// Every result is measured,', [
    "import { observeDriver } from '../tools/observe-hashless.mjs';",
    "import { availableParallelism,cpus } from 'node:os';",
    'observeDriver(runner);',
    'const timings = {start:Date.now(), cpu:cpus()[0]?.model, parallelism:availableParallelism(), hosts:[], load:[]};',
    'const cpuSample = () => {',
    '  const read = name => {try {return readFileSync(name,"utf8")} catch {return ""}};',
    '  timings.load.push({at:Date.now(),stat:read("/proc/stat").split("\\n")[0], pressure:read("/proc/pressure/cpu").split("\\n")[0], quota:read("/sys/fs/cgroup/cpu.max"), cgroup:read("/sys/fs/cgroup/cpu.stat")});',
    '};',
    'const cpuSampler=setInterval(cpuSample,1000).unref();',
    'cpuSample();',
    '// Every result is measured,',
  ].join('\n'));
  // Preserve successful subtest names too. The normal report retains only
  // their count. No browser calls or extra work inside the deadline.
  swap('    rows.push(...results);', [
    '    rows.push(...results);',
    '    const named = Object.fromEntries(results.map(r => [testId(r),',
    '      (r.subtests ?? []).map(s => [s.name,s.status])]));',
    '    writeFileSync(process.env.STAGE+"-assertions.json",JSON.stringify(named));',
  ].join('\n'));
  swap('      const host = spawn(cmd, hostArgs, {', '      const sample={at:Date.now()}; timings.hosts.push(sample);\n      const host = spawn(cmd, hostArgs, {');
  swap('      hosts.push(host);','      hosts.push(host);\n      host.once("exit",()=>{sample.exit=Date.now()});');
  swap("      endpoints.push('--ws', /ws:","      sample.ready=Date.now();\n      endpoints.push('--ws', /ws:");
  swap("    const run = spawn(process.execPath,","    timings.driverStart=Date.now();\n    const run = spawn(process.execPath,");
  swap('    for (const host of hosts) host.kill();','    timings.kill=Date.now();\n    for (const host of hosts) host.kill();');
  swap('    lock?.close();','    lock?.close();\n    clearInterval(cpuSampler); cpuSample(); timings.end=Date.now();\n    writeFileSync(process.env.STAGE+"-suite.json",JSON.stringify(timings));');
  writeFileSync('test/wpt-observed.mjs',src);
}
