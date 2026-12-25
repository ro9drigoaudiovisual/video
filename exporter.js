import {
  Input, ALL_FORMATS, BlobSource, VideoSampleSink, AudioBufferSink,
  Output, BufferTarget, Mp4OutputFormat, CanvasSource, AudioBufferSource, Quality, canEncodeAudio
} from './mediabunny.min.mjs';
import { registerAacEncoder } from './mediabunny-aac-encoder.mjs';

const AUDIO_RATE = 48000;
const clamp = (v) => Math.max(-1, Math.min(1, v));

export async function renderProject({ media, clips, tracks, width, height, fit, onProgress }) {
  const duration = Math.max(0, ...clips.map(c => c.start + c.out - c.in));
  if (!duration) throw Error('La línea de tiempo está vacía.');
  const assetMap = new Map();
  const assetIds = new Set(clips.map(c => c.mediaId));
  for (const id of assetIds) {
    const item = media.find(m => m.id === id);
    if (!item?.file) throw Error('Falta un medio original. Vuelve a importarlo.');
    const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(item.file) });
    const videoTrack = await input.getPrimaryVideoTrack();
    const audioTrack = await input.getPrimaryAudioTrack();
    if (videoTrack && !await videoTrack.canDecode()) throw Error('No se puede decodificar ' + item.name);
    if (audioTrack && !await audioTrack.canDecode()) throw Error('No se puede decodificar el audio de ' + item.name);
    assetMap.set(id, {
      track: videoTrack,
      video: videoTrack ? new VideoSampleSink(videoTrack) : null,
      audio: audioTrack && await audioTrack.canDecode() ? new AudioBufferSink(audioTrack) : null
    });
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });
  const output = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() });
  const firstVideo = clips.filter(c => tracks.find(t => t.id === c.trackId)?.type === 'video')
    .sort((a, b) => a.start - b.start)[0];
  if (!firstVideo) throw Error('Añade un vídeo a la línea de tiempo.');
  const metrics = await assetMap.get(firstVideo.mediaId).track.computeFrameRateMetrics();
  const fps = metrics.bestGuessFrameRate;
  const rate = Number.isFinite(fps) && fps > 0 && fps <= 120 ? fps : 30;
  const videoSource = new CanvasSource(canvas, { codec: 'avc', quality: new Quality('high') });
  output.addVideoTrack(videoSource);
  const hasAudio = clips.some(c => assetMap.get(c.mediaId)?.audio && !tracks.find(t => t.id === c.trackId)?.muted);
  if (hasAudio && !await canEncodeAudio('aac', {
    numberOfChannels: 2, sampleRate: AUDIO_RATE, quality: new Quality('high')
  })) registerAacEncoder();
  const audioSource = hasAudio ? new AudioBufferSource({ codec: 'aac', quality: new Quality('high') }) : null;
  if (audioSource) output.addAudioTrack(audioSource);
  await output.start();
  const trackIndex = id => tracks.findIndex(t => t.id === id);
  const frameCount = Math.ceil(duration * rate - 1e-6);
  try {
    for (let i = 0; i < frameCount; i++) {
      const t = i / rate;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, width, height);
      const visible = clips.filter(c => {
        const track = tracks.find(x => x.id === c.trackId);
        return track?.type === 'video' && !track.hidden && c.start <= t && t < c.start + c.out - c.in;
      }).sort((a,b) => trackIndex(a.trackId) - trackIndex(b.trackId));
      const clip = visible.at(-1);
      if (clip) {
        const sample = await assetMap.get(clip.mediaId).video?.getSample(clip.in + t - clip.start);
        if (!sample) throw Error('No se pudo leer un fotograma de ' + media.find(m => m.id === clip.mediaId).name);
        const sw = sample.displayWidth, sh = sample.displayHeight;
        const scale = fit === 'cover' ? Math.max(width/sw, height/sh) : Math.min(width/sw, height/sh);
        const dw = fit === 'stretch' ? width : sw*scale;
        const dh = fit === 'stretch' ? height : sh*scale;
        sample.draw(ctx, (width-dw)/2, (height-dh)/2, dw, dh);
        sample.close();
      }
      await videoSource.add(t, Math.min(1/rate, duration-t));
      if (i % 30 === 0) onProgress(Math.round(i/frameCount*85));
    }
    videoSource.close();
    if (audioSource) {
      const seconds = Math.ceil(duration);
      for (let sec = 0; sec < seconds; sec++) {
        const count = Math.round(Math.min(1, duration-sec) * AUDIO_RATE);
        const buffer = new AudioBuffer({ length: count, numberOfChannels: 2, sampleRate: AUDIO_RATE });
        const left = buffer.getChannelData(0), right = buffer.getChannelData(1);
        const active = clips.filter(c => {
          const track = tracks.find(x => x.id === c.trackId);
          return track && !track.muted && assetMap.get(c.mediaId)?.audio &&
            c.start < sec + 1 && c.start + c.out - c.in > sec;
        });
        for (const clip of active) {
          const sink = assetMap.get(clip.mediaId).audio;
          const from = Math.max(sec, clip.start);
          const to = Math.min(sec+1, clip.start+clip.out-clip.in);
          const srcFrom = clip.in + from - clip.start;
          const srcTo = clip.in + to - clip.start;
          const previous = await sink.getBuffer(srcFrom);
          const blocks = [];
          if (previous) blocks.push(previous);
          for await (const block of sink.buffers(srcFrom, srcTo)) {
            if (!blocks.some(x => Math.abs(x.timestamp-block.timestamp)<1e-6)) blocks.push(block);
          }
          for (const block of blocks) {
            const b=block.buffer, sr=b.sampleRate, a=b.getChannelData(0), z=b.getChannelData(Math.min(1,b.numberOfChannels-1));
            const start=Math.max(0,Math.ceil((Math.max(from,clip.start+block.timestamp-clip.in)-sec)*AUDIO_RATE));
            const end=Math.min(count,Math.ceil((Math.min(to,clip.start+block.timestamp+block.duration-clip.in)-sec)*AUDIO_RATE));
            for(let k=start;k<end;k++){
              const index=Math.floor((clip.in+sec+k/AUDIO_RATE-clip.start-block.timestamp)*sr);
              if(index>=0 && index<a.length){left[k]+=a[index];right[k]+=z[index]}
            }
          }
        }
        for(let k=0;k<count;k++){left[k]=clamp(left[k]);right[k]=clamp(right[k])}
        await audioSource.add(buffer);
        onProgress(85+Math.round((sec+1)/seconds*14));
      }
      audioSource.close();
    }
    await output.finalize();
    onProgress(100);
    return new Blob([output.target.buffer], {type:'video/mp4'});
  } catch (error) {
    videoSource.close();
    audioSource?.close();
    throw error;
  }
}
