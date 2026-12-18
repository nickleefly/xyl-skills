// Blob URLs keep large exports out of the browser's data URL limit.
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.target !== 'blob') return;
  if (msg.release) URL.revokeObjectURL(msg.release);
  reply(msg.release ? true : URL.createObjectURL(new Blob([msg.body], { type: msg.mime })));
});
