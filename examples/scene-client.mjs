// Intersect the manifest with the formats this client can decode.
// Older ABI 4 manifests only described player operations.
export function sceneCapabilities(manifest) {
  if (manifest?.abi !== 4 || manifest.wireVersion !== 18)
    throw new Error('Expected the ABI 4 player and KSC0 version 18');
  if (manifest.representations !== undefined &&
      (!Array.isArray(manifest.representations) || !manifest.representations.includes('image')))
    throw new Error('Expected image scenes');
  return {
    scrollRepairs: manifest.scrollRepairs === 1,
    representations: ['image'],
    retainedFrames: manifest.retainedFrames === true,
    scrollDeltas: manifest.scrollDeltas === true,
  };
}

// send is bound to the target session. Install the frame listener first.
export async function startImageStream(send, manifest, {
  width, height, fps, allowPartial, verticalScrollStrips, scrollRepairs, inkPatches, fullFrameRecovery, prefer = 'image',
}) {
  const player = sceneCapabilities(manifest);
  const fallback = prefer !== 'image';
  const params = {width, height};
  if (fps !== undefined) params.fps = fps;
  if (allowPartial === true && player.retainedFrames) params.allowPartial = true;
  if (!fallback && params.allowPartial && player.scrollDeltas && verticalScrollStrips === 1)
    params.verticalScrollStrips = 1;

  if (params.verticalScrollStrips && player.scrollRepairs && scrollRepairs === 1)
    params.scrollRepairs = 1;
  if (!fallback && params.allowPartial && inkPatches === 1) params.inkPatches = 1;
  if (!params.allowPartial && fullFrameRecovery === 1) params.fullFrameRecovery = 1;
  const reply = await send('Kitesurf.startSceneStream', params);
  const result = {
    representation: 'image', fallback, heartbeatMs: reply.heartbeatMs,
    verticalScrollStrips: params.verticalScrollStrips === 1 && reply.verticalScrollStrips === 1,
  };
  if (scrollRepairs !== undefined)
    result.scrollRepairs = result.verticalScrollStrips && params.scrollRepairs === 1 && reply.scrollRepairs === 1;
  if (fullFrameRecovery !== undefined)
    result.fullFrameRecovery = params.fullFrameRecovery === 1 && reply.fullFrameRecovery === 1;
  if (inkPatches !== undefined)
    result.inkPatches = params.inkPatches === 1 && reply.inkPatches === 1;
  return result;
}
