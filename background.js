const RULE_ID_START = 1000;
let currentRuleId = RULE_ID_START + 1;

chrome.runtime.onInstalled.addListener(async () => {
  await cleanupRules();
});

chrome.runtime.onStartup.addListener(async () => {
  await cleanupRules();
});

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'download') {
    handleDownload(request.url, request.referrer, request.method)
      .then(result => sendResponse(result))
      .catch(error => {
        console.error('Download error:', error);
        sendResponse({ error: error.message });
      });
    return true;
  } else if (request.action === 'getTabId') {
    sendResponse({ tabId: sender.tab?.id });
  } else if (request.action === 'removeRule') {
    removeRule(request.ruleId)
      .then(() => sendResponse({ success: true }))
      .catch(error => sendResponse({ error: error.message }));
    return true;
  }
  return true;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.local.remove([`videos_${tabId}`, `iframes_${tabId}`]);
});

async function cleanupRules() {
  try {
    const rules = await chrome.declarativeNetRequest.getDynamicRules();
    const ruleIds = rules.map(rule => rule.id);
    if (ruleIds.length > 0) {
      await chrome.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: ruleIds
      });
    }
    currentRuleId = RULE_ID_START;
  } catch (error) {
    console.error('Error cleaning up rules:', error);
  }
}

async function handleDownload(url, referrer, method) {
  try {
    if (method === 'hls') {
      const html = generateHLSDownloadPage(url, referrer);
      // Use data URI instead of blob URL (service workers don't support URL.createObjectURL)
      const dataUri = 'data:text/html;charset=utf-8,' + encodeURIComponent(html);
      await chrome.tabs.create({ url: dataUri });
      return { success: true };
    } else if (method === 'fetch') {
      return await downloadWithReferrer(url, referrer);
    } else {
      const downloadId = await chrome.downloads.download({
        url: url,
        filename: getFilenameFromUrl(url),
        saveAs: true
      });
      return { success: true, downloadId };
    }
  } catch (error) {
    console.error('Download error:', error);
    throw error;
  }
}

async function downloadWithReferrer(url, referrer) {
  const ruleId = currentRuleId++;
  const urlObj = new URL(url);
  
  await cleanupOldRules();
  
  const rules = [{
    id: ruleId,
    priority: 1,
    action: {
      type: 'modifyHeaders',
      requestHeaders: [
        {
          header: 'Referer',
          operation: 'set',
          value: referrer
        },
        {
          header: 'Origin',
          operation: 'set',
          value: new URL(referrer).origin
        }
      ]
    },
    condition: {
      urlFilter: `*://${urlObj.hostname}/*`,
      resourceTypes: ['xmlhttprequest', 'media', 'other', 'image']
    }
  }];
  
  await chrome.declarativeNetRequest.updateDynamicRules({
    addRules: rules,
    removeRuleIds: []
  });
  
  // Return rule info so popup can do the actual fetch
  return { 
    success: true, 
    ruleId,
    readyToDownload: true
  };
}

async function cleanupOldRules() {
  try {
    const rules = await chrome.declarativeNetRequest.getDynamicRules();
    if (rules.length > 10) {
      const oldRuleIds = rules.slice(0, rules.length - 10).map(r => r.id);
      await chrome.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: oldRuleIds
      });
    }
  } catch (error) {
    console.error('Error cleaning old rules:', error);
  }
}

async function removeRule(ruleId) {
  try {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [ruleId]
    });
  } catch (error) {
    console.error('Error removing rule:', error);
  }
}

function getFilenameFromUrl(url) {
  try {
    const urlObj = new URL(url);
    const pathname = urlObj.pathname;
    const filename = pathname.substring(pathname.lastIndexOf('/') + 1);
    return filename || 'video.mp4';
  } catch {
    return 'video.mp4';
  }
}

function generateHLSDownloadPage(url, referrer) {
  const escapedUrl = url.replace(/'/g, "\\'");
  const escapedReferrer = referrer.replace(/'/g, "\\'");
  const isDash = url.toLowerCase().includes('.mpd');
  const streamType = isDash ? 'DASH' : 'HLS';
  
  // Use single quotes for attributes to avoid issues with encodeURIComponent
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset='UTF-8'>
  <title>${streamType} Video Downloader</title>
  <script src='https://cdn.jsdelivr.net/npm/hls.js@latest'></script>
  ${isDash ? "<script src='https://cdn.dashjs.org/latest/dash.all.min.js'></script>" : ''}
  <style>
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      background: #1a1a1a;
      color: #e0e0e0;
      padding: 40px;
      max-width: 800px;
      margin: 0 auto;
    }
    h1 { font-size: 24px; margin-bottom: 20px; }
    h3 { font-size: 16px; margin: 15px 0 10px; }
    h4 { font-size: 14px; margin: 15px 0 10px; }
    video {
      width: 100%;
      max-width: 640px;
      background: #000;
      border-radius: 8px;
      margin: 20px 0;
    }
    .info {
      background: #242424;
      padding: 20px;
      border-radius: 8px;
      margin: 20px 0;
    }
    button {
      background: #4a9eff;
      color: white;
      border: none;
      padding: 12px 24px;
      border-radius: 6px;
      cursor: pointer;
      font-size: 14px;
      margin: 5px 5px 5px 0;
      transition: background 0.2s;
    }
    button:hover {
      background: #3a8eef;
    }
    .url {
      background: #2d2d2d;
      padding: 10px;
      border-radius: 4px;
      word-break: break-all;
      margin: 10px 0;
      font-family: 'Courier New', monospace;
      font-size: 12px;
    }
    p { line-height: 1.6; margin: 10px 0; }
    .badge {
      display: inline-block;
      background: #4a9eff;
      color: white;
      padding: 4px 12px;
      border-radius: 4px;
      font-size: 12px;
      font-weight: 600;
      margin-bottom: 10px;
    }
  </style>
</head>
<body>
  <h1>${streamType} Video Player & Downloader</h1>
  <div class='badge'>${streamType} Stream</div>
  
  <video id='video' controls></video>
  
  <div class='info'>
    <h3>Stream URL:</h3>
    <div class='url'>${url}</div>
    
    <h3>Referrer:</h3>
    <div class='url'>${referrer}</div>
    
    <h3>Download Instructions:</h3>
    <p>To download this ${streamType} stream, use one of these methods:</p>
    
    <h4>Method 1: yt-dlp (Recommended)</h4>
    <div class='url' id='ytdlpCmd'>yt-dlp --referer "${referrer}" "${url}"</div>
    <button onclick='copyCommand("ytdlp")'>Copy Command</button>
    
    <h4>Method 2: ffmpeg</h4>
    <div class='url' id='ffmpegCmd'>ffmpeg -headers "Referer: ${referrer}" -i "${url}" -c copy output.mp4</div>
    <button onclick='copyCommand("ffmpeg")'>Copy Command</button>
    
    ${isDash ? `<h4>Method 3: N_m3u8DL-RE (For DASH)</h4>
    <div class='url' id='nm3u8Cmd'>N_m3u8DL-RE "${url}" --header "Referer:${referrer}"</div>
    <button onclick='copyCommand("nm3u8")'>Copy Command</button>` : ''}
    
    <h4>Method ${isDash ? '4' : '3'}: Record with Browser Extension</h4>
    <p>Right-click on the video above and use a screen recorder extension or browser's built-in recording features.</p>
  </div>

  <script>
    const video = document.getElementById('video');
    const videoSrc = '${escapedUrl}';
    const isDash = ${isDash};
    
    if (isDash && typeof dashjs !== 'undefined') {
      const player = dashjs.MediaPlayer().create();
      player.extend('RequestModifier', function() {
        return {
          modifyRequestHeader: function(xhr) {
            xhr.setRequestHeader('Referer', '${escapedReferrer}');
            return xhr;
          }
        };
      });
      player.initialize(video, videoSrc, true);
      console.log('DASH player initialized');
    } else if (!isDash && typeof Hls !== 'undefined' && Hls.isSupported()) {
      const hls = new Hls({
        xhrSetup: function(xhr, url) {
          xhr.setRequestHeader('Referer', '${escapedReferrer}');
        }
      });
      hls.loadSource(videoSrc);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, function() {
        console.log('HLS manifest loaded');
      });
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = videoSrc;
    } else {
      console.error('No supported player found');
      const msg = document.createElement('p');
      msg.style.color = '#dc3545';
      msg.style.marginTop = '10px';
      msg.textContent = '⚠️ Your browser does not support this stream format. Please use the download commands below.';
      video.insertAdjacentElement('afterend', msg);
    }
    
    function copyCommand(type) {
      let command;
      if (type === 'ytdlp') {
        command = document.getElementById('ytdlpCmd').textContent;
      } else if (type === 'ffmpeg') {
        command = document.getElementById('ffmpegCmd').textContent;
      } else if (type === 'nm3u8') {
        command = document.getElementById('nm3u8Cmd').textContent;
      }
      navigator.clipboard.writeText(command).then(() => {
        alert('Command copied to clipboard!');
      }).catch(err => {
        console.error('Failed to copy:', err);
      });
    }
  </script>
</body>
</html>`;
}