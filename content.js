let detectionTimeout = null;
let lastDetectionTime = 0;
const DETECTION_THROTTLE = 1000;
let interceptedUrls = new Set();

// Wait for DOM before injecting
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

function init() {
  injectNetworkInterceptor();
  initVideoMonitoring();
}

// Listen for intercepted URLs from injected script
window.addEventListener('message', (event) => {
  if (event.source !== window) return;
  if (event.data.type === 'VIDEO_URL_DETECTED') {
    console.log('Video Detector: Intercepted URL:', event.data.url);
    interceptedUrls.add(event.data.url);
    throttledDetect();
  }
});

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'forceDetect') {
    detectAndStore();
    sendResponse({ success: true });
  }
  return true;
});

function injectNetworkInterceptor() {
  // Use a safer injection method that bypasses CSP
  try {
    const scriptContent = `
      (function() {
        if (window.__videoDetectorInjected) return;
        window.__videoDetectorInjected = true;
        
        const videoExtensions = ['.m3u8', '.mpd', '.mp4', '.webm', '.ts'];
        const detectedUrls = new Set();
        
        function notifyExtension(url) {
          if (!detectedUrls.has(url)) {
            detectedUrls.add(url);
            window.postMessage({ type: 'VIDEO_URL_DETECTED', url: url }, '*');
          }
        }
        
        function isVideoUrl(url) {
          try {
            return videoExtensions.some(ext => url.includes(ext));
          } catch (e) {
            return false;
          }
        }
        
        // Intercept fetch
        const originalFetch = window.fetch;
        window.fetch = function(...args) {
          try {
            const url = typeof args[0] === 'string' ? args[0] : args[0]?.url;
            if (url && isVideoUrl(url)) {
              notifyExtension(url);
            }
          } catch (e) {}
          return originalFetch.apply(this, args);
        };
        
        // Intercept XMLHttpRequest
        const originalOpen = XMLHttpRequest.prototype.open;
        XMLHttpRequest.prototype.open = function(method, url, ...rest) {
          try {
            if (url && isVideoUrl(url)) {
              notifyExtension(url);
            }
          } catch (e) {}
          return originalOpen.call(this, method, url, ...rest);
        };
        
        // Monitor video element sources
        const observer = new MutationObserver((mutations) => {
          mutations.forEach(mutation => {
            try {
              if (mutation.type === 'attributes' && mutation.target.tagName === 'VIDEO') {
                const src = mutation.target.src || mutation.target.currentSrc;
                if (src && isVideoUrl(src)) {
                  notifyExtension(src);
                }
              }
            } catch (e) {}
          });
        });
        
        observer.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ['src'],
          subtree: true
        });
      })();
    `;
    
    // Create script element with src to bypass CSP
    const script = document.createElement('script');
    const blob = new Blob([scriptContent], { type: 'text/javascript' });
    const url = URL.createObjectURL(blob);
    script.src = url;
    script.onload = () => URL.revokeObjectURL(url);
    (document.head || document.documentElement).appendChild(script);
  } catch (e) {
    console.log('Video Detector: Could not inject network interceptor due to CSP restrictions');
    // Fallback: continue without network interception
  }
}

function initVideoMonitoring() {
  detectAndStore();
  
  const observer = new MutationObserver((mutations) => {
    let shouldDetect = false;
    
    for (const mutation of mutations) {
      if (mutation.addedNodes.length > 0) {
        for (const node of mutation.addedNodes) {
          if (node.nodeType === 1) {
            if (node.tagName === 'VIDEO' || node.tagName === 'IFRAME' ||
                node.tagName === 'SCRIPT' ||
                node.querySelector?.('video, iframe, script')) {
              shouldDetect = true;
              break;
            }
          }
        }
      }
      
      if (mutation.type === 'attributes' && 
          (mutation.target.tagName === 'VIDEO' || mutation.target.tagName === 'IFRAME')) {
        shouldDetect = true;
      }
      
      if (shouldDetect) break;
    }
    
    if (shouldDetect) {
      throttledDetect();
    }
  });
  
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['src', 'data-src']
  });
  
  document.addEventListener('loadedmetadata', (e) => {
    if (e.target.tagName === 'VIDEO') {
      throttledDetect();
    }
  }, true);
}

function throttledDetect() {
  const now = Date.now();
  if (now - lastDetectionTime < DETECTION_THROTTLE) {
    clearTimeout(detectionTimeout);
    detectionTimeout = setTimeout(detectAndStore, DETECTION_THROTTLE);
    return;
  }
  
  lastDetectionTime = now;
  detectAndStore();
}

async function detectAndStore() {
  const videos = detectVideos();
  const iframes = detectIframes();
  
  console.log('Video Detector: Detected', videos.length, 'videos and', iframes.length, 'iframes');
  
  const tabId = await getTabId();
  if (tabId) {
    chrome.storage.local.set({
      [`videos_${tabId}`]: videos,
      [`iframes_${tabId}`]: iframes
    });
  }
}

async function getTabId() {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ action: 'getTabId' }, (response) => {
      resolve(response?.tabId);
    });
  });
}

function extractSproutVideoUrl(embedlyUrl) {
  const prefix = "https://cdn.embedly.com/widgets/media.html?src=";

  if (!embedlyUrl.startsWith(prefix)) {
    return null; // not an embedly sproutvideo url
  }

  try {
    const urlObj = new URL(embedlyUrl);
    const src = urlObj.searchParams.get("src");
    return src ? decodeURIComponent(src) : null;
  } catch (e) {
    return null; // invalid URL
  }
}


function detectVideos() {
  const videos = [];
  const seenUrls = new Set();
  
  // Helper to add video if not seen
  const addVideo = (src, width = null, height = null, duration = null) => {
    if (src && !src.startsWith('blob:') && !src.startsWith('data:') && !seenUrls.has(src)) {
      seenUrls.add(src);
      videos.push({ src, width, height, duration });
    }
  };
  
  // 0. Add intercepted URLs from network monitoring
  interceptedUrls.forEach(url => {
    addVideo(url);
  });
  
  // 1. Detect from <video> elements
  document.querySelectorAll('video').forEach(video => {
    const src = video.src || video.currentSrc;
    addVideo(src, video.videoWidth || video.offsetWidth, video.videoHeight || video.offsetHeight, 
             video.duration && isFinite(video.duration) ? video.duration : null);
    
    // Source elements
    video.querySelectorAll('source').forEach(source => {
      addVideo(source.src, video.videoWidth || video.offsetWidth, video.videoHeight || video.offsetHeight,
               video.duration && isFinite(video.duration) ? video.duration : null);
    });
    
    // Data attributes for lazy loading
    ['data-src', 'data-video-src', 'data-lazy-src', 'data-stream-url', 'data-hls-url', 'data-dash-url'].forEach(attr => {
      const dataSrc = video.getAttribute(attr);
      if (dataSrc) {
        addVideo(dataSrc, video.videoWidth || video.offsetWidth, video.videoHeight || video.offsetHeight,
                 video.duration && isFinite(video.duration) ? video.duration : null);
      }
    });
  });
  
  // 2. Search for m3u8 and mpd URLs in the entire page HTML
  const htmlContent = document.documentElement.innerHTML;
  const urlPatterns = [
    /https?:\/\/[^\s"'<>]+\.m3u8[^\s"'<>]*/gi,
    /https?:\/\/[^\s"'<>]+\.mpd[^\s"'<>]*/gi,
    /https?:\/\/[^\s"'<>]+\/playlist\.m3u8[^\s"'<>]*/gi,
    /https?:\/\/[^\s"'<>]+\/master\.m3u8[^\s"'<>]*/gi,
    /https?:\/\/[^\s"'<>]+\/manifest\.mpd[^\s"'<>]*/gi
  ];
  
  urlPatterns.forEach(pattern => {
    const matches = htmlContent.match(pattern);
    if (matches) {
      matches.forEach(url => {
        // Clean up the URL (remove trailing quotes, brackets, etc)
        url = url.replace(/["\\')\]}>]+$/, '');
        addVideo(url);
      });
    }
  });
  
  // 3. Search in script tags for video URLs
  document.querySelectorAll('script').forEach(script => {
    const scriptContent = script.textContent;
    urlPatterns.forEach(pattern => {
      const matches = scriptContent.match(pattern);
      if (matches) {
        matches.forEach(url => {
          url = url.replace(/["\\')\]}>]+$/, '');
          addVideo(url);
        });
      }
    });
    
    // Also look for common video URL patterns in JSON
    const videoUrlPatterns = [
      /"url"\s*:\s*"(https?:\/\/[^"]+\.(mp4|webm|m3u8|mpd)[^"]*)"/gi,
      /"src"\s*:\s*"(https?:\/\/[^"]+\.(mp4|webm|m3u8|mpd)[^"]*)"/gi,
      /"stream"\s*:\s*"(https?:\/\/[^"]+\.(mp4|webm|m3u8|mpd)[^"]*)"/gi,
      /"video"\s*:\s*"(https?:\/\/[^"]+\.(mp4|webm|m3u8|mpd)[^"]*)"/gi,
      /"file"\s*:\s*"(https?:\/\/[^"]+\.(mp4|webm|m3u8|mpd)[^"]*)"/gi
    ];
    
    videoUrlPatterns.forEach(pattern => {
      let match;
      while ((match = pattern.exec(scriptContent)) !== null) {
        addVideo(match[1]);
      }
    });
  });
  
  // 4. Check for common video player data attributes on divs
  document.querySelectorAll('[data-video-url], [data-stream-url], [data-src], [data-file], [data-video], [data-stream]').forEach(el => {
    ['data-video-url', 'data-stream-url', 'data-src', 'data-file', 'data-video', 'data-stream'].forEach(attr => {
      const url = el.getAttribute(attr);
      if (url && (url.includes('.m3u8') || url.includes('.mpd') || url.includes('.mp4') || url.includes('.webm'))) {
        addVideo(url);
      }
    });
  });
  
  // 5. Try to detect videos in accessible iframes
  document.querySelectorAll('iframe').forEach(iframe => {
    try {
      if (iframe.src.startsWith('https://cdn.embedly.com/widgets/media.html?src=')) {
        const embedly = extractSproutVideoUrl(iframe.src);
        if (embedly.length > 3) {
          addVideo(embedly);
        }
      }
      const iframeDoc = iframe.contentDocument || iframe.contentWindow?.document;
      if (iframeDoc) {
        iframeDoc.querySelectorAll('video').forEach(video => {
          const src = video.src || video.currentSrc;
          addVideo(src, video.videoWidth, video.videoHeight,
                   video.duration && isFinite(video.duration) ? video.duration : null);
        });
      }
    } catch (e) {
      // Cross-origin iframe
    }
  });
  
  // 6. Check window objects for video players (HLS.js, Dash.js, etc)
  try {
    // Check for Hls.js instances
    if (window.Hls && window.Hls.DefaultConfig) {
      // Try to find HLS instances in the page
      const elements = document.querySelectorAll('video');
      elements.forEach(video => {
        if (video.src && video.src.includes('.m3u8')) {
          addVideo(video.src, video.videoWidth, video.videoHeight);
        }
      });
    }
  } catch (e) {
    // Ignore
  }
  
  return videos;
}

function detectIframes() {
  const iframes = [];
  
  document.querySelectorAll('iframe').forEach(iframe => {
    if (iframe.src && !iframe.src.startsWith('about:') && !iframe.src.startsWith('javascript:')) {
      iframes.push({
        src: iframe.src,
        width: iframe.offsetWidth,
        height: iframe.offsetHeight
      });
    }
  });
  
  return iframes;
}
