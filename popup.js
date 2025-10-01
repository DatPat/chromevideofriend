
let currentTab = 'videos';
let videos = [];
let iframes = [];
let activeDownloads = new Map();

document.addEventListener('DOMContentLoaded', () => {
  loadVideos();
  setupEventListeners();
  startDownloadMonitoring();
});

function setupEventListeners() {
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  document.getElementById('refreshBtn').addEventListener('click', () => {
    forceRefresh();
  });

  document.getElementById('clearStatus').addEventListener('click', () => {
    activeDownloads.clear();
    updateDownloadStatus();
  });
}

function switchTab(tab) {
  currentTab = tab;
  
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  });
  
  document.querySelectorAll('.tab-content').forEach(content => {
    content.classList.toggle('active', content.id === `${tab}Tab`);
  });
}

async function forceRefresh() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  chrome.tabs.sendMessage(tab.id, { action: 'forceDetect' });
  setTimeout(loadVideos, 300);
}

async function loadVideos() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  
  const result = await chrome.storage.local.get([`videos_${tab.id}`, `iframes_${tab.id}`]);
  
  videos = result[`videos_${tab.id}`] || [];
  iframes = result[`iframes_${tab.id}`] || [];
  
  // Debug logging
  console.log('Video Detector: Found', videos.length, 'videos');
  if (videos.length > 0) {
    console.log('Video URLs:', videos.map(v => v.src));
  }
  
  renderVideos();
  renderIframes();
  updateCounts();
}

function updateCounts() {
  document.getElementById('videoCount').textContent = videos.length;
  document.getElementById('iframeCount').textContent = iframes.length;
}

function renderVideos() {
  const container = document.getElementById('videoList');
  const emptyState = document.getElementById('noVideos');
  
  if (videos.length === 0) {
    container.innerHTML = '';
    emptyState.style.display = 'flex';
    return;
  }
  
  emptyState.style.display = 'none';
  container.innerHTML = videos.map((video, index) => {
    const isStreamingFormat = video.src.includes('.m3u8') || 
                              video.src.includes('.mpd') || 
                              video.src.includes('playlist') || 
                              video.src.includes('manifest');
    
    return `
    <div class="video-item">
      <div class="item-header">
        <div class="item-title">${truncateUrl(video.src)}</div>
        <div class="item-type">${getVideoType(video.src)}</div>
      </div>
      <div class="item-info">
        ${video.width && video.height ? `${video.width}×${video.height}` : 'Unknown size'}
        ${video.duration ? ` • ${formatDuration(video.duration)}` : ''}
      </div>
      <div class="item-actions">
        <button class="btn btn-primary" data-index="${index}" data-action="download">Download</button>
        ${isStreamingFormat ? `<button class="btn btn-stream" data-index="${index}" data-action="saveStream">💾 Save Stream</button>` : ''}
        <button class="btn" data-index="${index}" data-action="fetch">Download + Referrer</button>
        <button class="btn" data-index="${index}" data-action="copy">Copy URL</button>
        <button class="btn" data-index="${index}" data-action="ytdlp">yt-dlp</button>
      </div>
    </div>
  `;
  }).join('');
  
  container.querySelectorAll('.btn').forEach(btn => {
    btn.addEventListener('click', handleVideoAction);
  });
}

function renderIframes() {
  const container = document.getElementById('iframeList');
  const emptyState = document.getElementById('noIframes');
  
  if (iframes.length === 0) {
    container.innerHTML = '';
    emptyState.style.display = 'flex';
    return;
  }
  
  emptyState.style.display = 'none';
  container.innerHTML = iframes.map((iframe, index) => `
    <div class="iframe-item">
      <div class="item-header">
        <div class="item-title">${truncateUrl(iframe.src)}</div>
        <div class="item-type">IFRAME</div>
      </div>
      <div class="item-info">
        ${iframe.width && iframe.height ? `${iframe.width}×${iframe.height}` : 'Unknown size'}
      </div>
      <div class="item-actions">
        <button class="btn btn-primary" data-index="${index}" data-action="openIframe">Open</button>
        <button class="btn" data-index="${index}" data-action="copyIframe">Copy URL</button>
      </div>
    </div>
  `).join('');
  
  container.querySelectorAll('.btn').forEach(btn => {
    btn.addEventListener('click', handleIframeAction);
  });
}

async function handleVideoAction(e) {
  const button = e.target;
  const index = parseInt(button.dataset.index);
  const action = button.dataset.action;
  const video = videos[index];
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const referrer = tab.url;
  
  switch (action) {
    case 'download':
      button.disabled = true;
      await downloadVideo(video.src, referrer, 'direct');
      setTimeout(() => button.disabled = false, 2000);
      break;
    case 'saveStream':
      button.disabled = true;
      await downloadStream(video.src, referrer);
      setTimeout(() => button.disabled = false, 2000);
      break;
    case 'fetch':
      button.disabled = true;
      await downloadVideo(video.src, referrer, 'fetch');
      setTimeout(() => button.disabled = false, 2000);
      break;
    case 'copy':
      copyToClipboard(video.src);
      showNotification(button, 'Copied!');
      break;
    case 'ytdlp':
      const command = generateYtDlpCommand(video.src, referrer);
      copyToClipboard(command);
      showNotification(button, 'Copied!');
      break;
  }
}

async function handleIframeAction(e) {
  const index = parseInt(e.target.dataset.index);
  const action = e.target.dataset.action;
  const iframe = iframes[index];
  
  switch (action) {
    case 'openIframe':
      chrome.tabs.create({ url: iframe.src });
      break;
    case 'copyIframe':
      copyToClipboard(iframe.src);
      showNotification(e.target, 'Copied!');
      break;
  }
}

async function downloadWithFetch(url, referrer) {
  const filename = getFilenameFromUrl(url);
  const downloadId = 'fetch_' + Date.now();
  
  // Create download entry
  activeDownloads.set(downloadId, {
    id: downloadId,
    filename: filename,
    url: url,
    method: 'fetch',
    progress: 0,
    status: 'preparing',
    bytesReceived: 0,
    totalBytes: 0
  });
  updateDownloadStatus();
  
  try {
    // Set up declarativeNetRequest rule
    const setupResponse = await chrome.runtime.sendMessage({
      action: 'download',
      url: url,
      referrer: referrer,
      method: 'fetch'
    });
    
    if (!setupResponse.success) {
      throw new Error('Failed to setup download rules');
    }
    
    const ruleId = setupResponse.ruleId;
    
    // Wait a bit for rule to be active
    await new Promise(resolve => setTimeout(resolve, 100));
    
    // Update status
    const download = activeDownloads.get(downloadId);
    download.status = 'downloading';
    updateDownloadStatus();
    
    // Perform fetch with streaming
    const response = await fetch(url, {
      method: 'GET',
      credentials: 'omit',
      mode: 'cors'
    });
    
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }
    
    const contentLength = response.headers.get('content-length');
    download.totalBytes = contentLength ? parseInt(contentLength, 10) : 0;
    updateDownloadStatus();
    
    // Read stream with progress tracking
    const reader = response.body.getReader();
    const chunks = [];
    
    while (true) {
      const { done, value } = await reader.read();
      
      if (done) break;
      
      chunks.push(value);
      download.bytesReceived += value.length;
      
      if (download.totalBytes > 0) {
        download.progress = Math.round((download.bytesReceived / download.totalBytes) * 100);
      }
      
      updateDownloadStatus();
    }
    
    // Combine chunks into blob
    const blob = new Blob(chunks);
    download.status = 'complete';
    download.progress = 100;
    updateDownloadStatus();
    
    // Trigger download
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    
    // Cleanup
    setTimeout(() => {
      URL.revokeObjectURL(blobUrl);
      activeDownloads.delete(downloadId);
      updateDownloadStatus();
    }, 3000);
    
    // Remove rule
    chrome.runtime.sendMessage({
      action: 'removeRule',
      ruleId: ruleId
    });
    
  } catch (error) {
    console.error('Fetch download error:', error);
    const download = activeDownloads.get(downloadId);
    if (download) {
      download.status = 'interrupted';
      download.error = error.message;
      updateDownloadStatus();
      
      setTimeout(() => {
        activeDownloads.delete(downloadId);
        updateDownloadStatus();
      }, 5000);
    }
  }
}

async function downloadVideo(url, referrer, method) {
  if (method === 'fetch') {
    // Handle fetch download with progress tracking
    await downloadWithFetch(url, referrer);
  } else {
    const response = await chrome.runtime.sendMessage({
      action: 'download',
      url: url,
      referrer: referrer,
      method: method
    });
    
    if (response && response.downloadId) {
      const filename = getFilenameFromUrl(url);
      activeDownloads.set(response.downloadId, {
        id: response.downloadId,
        filename: filename,
        url: url,
        method: method,
        progress: 0,
        status: 'starting'
      });
      updateDownloadStatus();
    }
  }
}

async function downloadStream(url, referrer) {
  const filename = getFilenameFromUrl(url).replace(/\.(m3u8|mpd)$/, '.mp4');
  const downloadId = 'stream_' + Date.now();
  const isDash = url.toLowerCase().includes('.mpd');
  
  // Create download entry
  activeDownloads.set(downloadId, {
    id: downloadId,
    filename: filename,
    url: url,
    method: 'stream',
    progress: 0,
    status: 'preparing',
    bytesReceived: 0,
    totalBytes: 0,
    segmentsDownloaded: 0,
    totalSegments: 0
  });
  updateDownloadStatus();
  
  try {
    // Set up declarativeNetRequest rule
    const setupResponse = await chrome.runtime.sendMessage({
      action: 'download',
      url: url,
      referrer: referrer,
      method: 'fetch'
    });
    
    if (!setupResponse.success) {
      throw new Error('Failed to setup download rules');
    }
    
    const ruleId = setupResponse.ruleId;
    await new Promise(resolve => setTimeout(resolve, 100));
    
    const download = activeDownloads.get(downloadId);
    download.status = 'downloading';
    download.statusText = 'Fetching manifest...';
    updateDownloadStatus();
    
    // Fetch the manifest
    const manifestResponse = await fetch(url, {
      method: 'GET',
      credentials: 'omit',
      mode: 'cors'
    });
    
    if (!manifestResponse.ok) {
      throw new Error(`HTTP ${manifestResponse.status}: ${manifestResponse.statusText}`);
    }
    
    const manifestText = await manifestResponse.text();
    
    // Parse manifest and get segment URLs
    let segments = [];
    if (isDash) {
      segments = await parseDashManifest(manifestText, url);
    } else {
      segments = await parseM3U8Manifest(manifestText, url);
    }
    
    if (segments.length === 0) {
      throw new Error('No segments found in manifest');
    }
    
    download.totalSegments = segments.length;
    download.statusText = `Downloading ${segments.length} segments...`;
    updateDownloadStatus();
    
    // Download all segments
    const segmentChunks = [];
    for (let i = 0; i < segments.length; i++) {
      const segmentUrl = segments[i];
      
      try {
        const segmentResponse = await fetch(segmentUrl, {
          method: 'GET',
          credentials: 'omit',
          mode: 'cors'
        });
        
        if (!segmentResponse.ok) {
          console.warn(`Failed to download segment ${i + 1}/${segments.length}: ${segmentUrl}`);
          continue;
        }
        
        const segmentData = await segmentResponse.arrayBuffer();
        segmentChunks.push(segmentData);
        
        download.segmentsDownloaded = i + 1;
        download.bytesReceived += segmentData.byteLength;
        download.progress = Math.round(((i + 1) / segments.length) * 100);
        updateDownloadStatus();
        
      } catch (error) {
        console.warn(`Error downloading segment ${i + 1}:`, error);
      }
    }
    
    download.status = 'assembling';
    download.statusText = 'Assembling video file...';
    updateDownloadStatus();
    
    // Combine all segments into one blob
    const finalBlob = new Blob(segmentChunks, { type: 'video/mp4' });
    download.totalBytes = finalBlob.size;
    download.status = 'complete';
    download.progress = 100;
    download.statusText = 'Complete!';
    updateDownloadStatus();
    
    // Trigger download
    const blobUrl = URL.createObjectURL(finalBlob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    
    // Cleanup
    setTimeout(() => {
      URL.revokeObjectURL(blobUrl);
      activeDownloads.delete(downloadId);
      updateDownloadStatus();
    }, 3000);
    
    // Remove rule
    chrome.runtime.sendMessage({
      action: 'removeRule',
      ruleId: ruleId
    });
    
  } catch (error) {
    console.error('Stream download error:', error);
    const download = activeDownloads.get(downloadId);
    if (download) {
      download.status = 'interrupted';
      download.error = error.message;
      updateDownloadStatus();
      
      setTimeout(() => {
        activeDownloads.delete(downloadId);
        updateDownloadStatus();
      }, 5000);
    }
  }
}

async function parseM3U8Manifest(manifestText, baseUrl) {
  const lines = manifestText.split('\n').map(line => line.trim()).filter(line => line);
  const segments = [];
  
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    
    // Skip comments and tags (except for nested playlists)
    if (line.startsWith('#')) {
      // Check if it's a master playlist with variant streams
      if (line.startsWith('#EXT-X-STREAM-INF')) {
        // Next line is a variant playlist URL
        const nextLine = lines[i + 1];
        if (nextLine && !nextLine.startsWith('#')) {
          const variantUrl = resolveUrl(nextLine, baseUrl);
          // Fetch the variant playlist and parse it recursively
          try {
            const variantResponse = await fetch(variantUrl);
            const variantText = await variantResponse.text();
            return await parseM3U8Manifest(variantText, variantUrl);
          } catch (error) {
            console.warn('Failed to fetch variant playlist:', error);
          }
        }
      }
      continue;
    }
    
    // This is a segment URL
    if (!line.startsWith('#')) {
      const segmentUrl = resolveUrl(line, baseUrl);
      segments.push(segmentUrl);
    }
  }
  
  return segments;
}
async function parseDashManifest(manifestText, baseUrl) {
  const parser = new DOMParser();
  const xmlDoc = parser.parseFromString(manifestText, 'text/xml');
  const segments = [];
  
  // Find all SegmentTemplate or SegmentList elements
  const segmentTemplates = xmlDoc.querySelectorAll('SegmentTemplate');
  const segmentLists = xmlDoc.querySelectorAll('SegmentList');
  
  // Parse SegmentTemplate (most common)
  if (segmentTemplates.length > 0) {
    const template = segmentTemplates[0];
    const media = template.getAttribute('media');
    const initialization = template.getAttribute('initialization');
    const startNumber = parseInt(template.getAttribute('startNumber') || '1');
    
    const segmentTimeline = template.querySelector('SegmentTimeline');
    if (segmentTimeline) {
      const sElements = segmentTimeline.querySelectorAll('S');
      let segmentNumber = startNumber;
      
      for (const s of sElements) {
        const repeat = parseInt(s.getAttribute('r') || '0');
        for (let i = 0; i <= repeat; i++) {
          if (media) {
            let segmentUrl = media.replace('$Number$', segmentNumber);
            segmentUrl = resolveUrl(segmentUrl, baseUrl);
            segments.push(segmentUrl);
          }
          segmentNumber++;
        }
      }
    }
  }
  
  // Handling SegmentList parsing when no segments found from SegmentTemplate
  if (segmentLists.length > 0 && segments.length === 0) {
    const segmentList = segmentLists[0];
    const segmentUrls = segmentList.querySelectorAll('SegmentURL');
    
    for (const segmentUrl of segmentUrls) {
      const media = segmentUrl.getAttribute('media');
      if (media) {
        segments.push(resolveUrl(media, baseUrl));
      }
    }
  }
  
  return segments;
}

function resolveUrl(url, baseUrl) {
  try {
    // If it's already an absolute URL, return it
    if (url.startsWith('http://') || url.startsWith('https://')) {
      return url;
    }
    
    // Otherwise, resolve it relative to the base URL
    const base = new URL(baseUrl);
    if (url.startsWith('/')) {
      // Absolute path
      return base.origin + url;
    } else {
      // Relative path
      const basePath = base.pathname.substring(0, base.pathname.lastIndexOf('/') + 1);
      return base.origin + basePath + url;
    }
  } catch (error) {
    console.error('Error resolving URL:', url, baseUrl, error);
    return url;
  }
}

function startDownloadMonitoring() {
  chrome.downloads.onChanged.addListener((delta) => {
    if (activeDownloads.has(delta.id)) {
      const download = activeDownloads.get(delta.id);
      
      if (delta.state) {
        download.status = delta.state.current;
      }
      
      if (delta.paused) {
        download.paused = delta.paused.current;
      }
      
      if (delta.bytesReceived) {
        download.bytesReceived = delta.bytesReceived.current;
      }
      
      updateDownloadStatus();
      
      if (delta.state && (delta.state.current === 'complete' || delta.state.current === 'interrupted')) {
        setTimeout(() => {
          activeDownloads.delete(delta.id);
          updateDownloadStatus();
        }, 3000);
      }
    }
  });
  
  setInterval(async () => {
    if (activeDownloads.size > 0) {
      // Only query chrome.downloads for non-fetch downloads
      const chromeDownloadIds = Array.from(activeDownloads.keys()).filter(id => typeof id === 'number');
      
      if (chromeDownloadIds.length > 0) {
        const searches = await Promise.all(
          chromeDownloadIds.map(id => chrome.downloads.search({ id }))
        );
        
        searches.forEach((results) => {
          if (results.length > 0) {
            const info = results[0];
            if (activeDownloads.has(info.id)) {
              const download = activeDownloads.get(info.id);
              download.bytesReceived = info.bytesReceived;
              download.totalBytes = info.totalBytes;
              download.status = info.state;
              download.paused = info.paused;
              
              if (info.totalBytes > 0) {
                download.progress = Math.round((info.bytesReceived / info.totalBytes) * 100);
              }
            }
          }
        });
        
        updateDownloadStatus();
      }
    }
  }, 500);
}

function updateDownloadStatus() {
  const statusContainer = document.getElementById('downloadStatus');
  const downloadList = document.getElementById('downloadList');
  
  if (activeDownloads.size === 0) {
    statusContainer.style.display = 'none';
    return;
  }
  
  statusContainer.style.display = 'block';
  
  downloadList.innerHTML = Array.from(activeDownloads.values()).map(download => `
    <div class="download-item">
      <div class="download-name" title="${download.filename}">${download.filename}</div>
      <div class="download-progress">
        <div class="progress-bar">
          <div class="progress-fill" style="width: ${download.progress || 0}%"></div>
        </div>
        <div class="progress-text">${download.progress || 0}%</div>
      </div>
      <div class="download-status-text ${download.status === 'complete' ? 'complete' : download.status === 'interrupted' ? 'error' : ''}">
        ${formatDownloadStatus(download)}
      </div>
    </div>
  `).join('');
}

function formatDownloadStatus(download) {
  if (download.status === 'complete') return '✓ Complete';
  if (download.status === 'interrupted') {
    return download.error ? `✗ Failed: ${download.error}` : '✗ Failed';
  }
  if (download.status === 'assembling') return '🔧 Assembling file...';
  if (download.paused) return '⏸ Paused';
  if (download.status === 'preparing') return '🔄 Setting up referrer...';
  
  // For stream downloads with segments
  if (download.method === 'stream' && download.totalSegments > 0) {
    if (download.statusText) {
      return download.statusText;
    }
    return `Segment ${download.segmentsDownloaded}/${download.totalSegments}`;
  }
  
  if (download.bytesReceived && download.totalBytes) {
    const received = formatBytes(download.bytesReceived);
    const total = formatBytes(download.totalBytes);
    return `${received} / ${total}`;
  }
  
  if (download.bytesReceived) {
    return `${formatBytes(download.bytesReceived)} downloaded`;
  }
  
  if (download.method === 'fetch') {
    return '🔄 Downloading with referrer...';
  }
  
  return 'Downloading...';
}

function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return Math.round(bytes / Math.pow(k, i) * 100) / 100 + ' ' + sizes[i];
}

function generateYtDlpCommand(url, referrer) {
  return `yt-dlp --referer "${referrer}" "${url}"`;
}

function copyToClipboard(text) {
  navigator.clipboard.writeText(text);
}

function showNotification(button, text) {
  const originalText = button.textContent;
  button.textContent = text;
  button.classList.add('btn-success');
  setTimeout(() => {
    button.textContent = originalText;
    button.classList.remove('btn-success');
  }, 1500);
}

function truncateUrl(url, maxLength = 60) {
  if (url.length <= maxLength) return url;
  return url.substring(0, maxLength - 3) + '...';
}

function getVideoType(url) {
  const lower = url.toLowerCase();
  if (lower.includes('.m3u8') || lower.includes('playlist.m3u8') || lower.includes('master.m3u8')) return 'HLS';
  if (lower.includes('.mpd') || lower.includes('manifest.mpd')) return 'DASH';
  if (lower.includes('.mp4')) return 'MP4';
  if (lower.includes('.webm')) return 'WEBM';
  if (lower.includes('.mkv')) return 'MKV';
  if (lower.includes('.avi')) return 'AVI';
  if (lower.includes('.mov')) return 'MOV';
  if (lower.includes('.flv')) return 'FLV';
  return 'VIDEO';
}

function formatDuration(seconds) {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, '0')}`;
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