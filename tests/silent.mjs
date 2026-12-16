// Model the media clock, leaving the browser's real metadata, range seeks and
// codec handlers intact. No test is allowed to call the native play method.
export function silentMedia() {
  const media = HTMLMediaElement.prototype;
  const paused = Object.getOwnPropertyDescriptor(media, 'paused').get;
  const simulated = new WeakSet();
  window.previewOnly = { starts:0, denied:false, revoked:[], isPaused:el=>paused.call(el) };
  Object.defineProperty(media, 'paused', { get() { return !simulated.has(this); } });
  media.play = async function() {
    if (window.previewOnly.denied) throw new DOMException('Denied', 'NotAllowedError');
    if (!paused.call(this)) throw Error('Native media should remain paused');
    window.previewOnly.starts++;
    simulated.add(this);
    this.dispatchEvent(new Event('play'));
    this.dispatchEvent(new Event('playing'));
  };
  media.pause = function() {
    if (simulated.delete(this)) this.dispatchEvent(new Event('pause'));
  };
  const revoke = URL.revokeObjectURL.bind(URL);
  URL.revokeObjectURL = url => {
    window.previewOnly.revoked.push(url);
    revoke(url);
  };
}
