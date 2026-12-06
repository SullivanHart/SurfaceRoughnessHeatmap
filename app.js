// Svr Surface Roughness Metrology Dashboard Controller
let worker = null
let currentResult = null
let selectedFile = null
let analysisStartTime = 0
let analysisTimerInterval = null

function startAnalysisTimer () {
  analysisStartTime = performance.now()
  if (analysisTimerInterval) clearInterval(analysisTimerInterval)

  const statusTimerEl = document.getElementById('status-timer')
  if (statusTimerEl) {
    statusTimerEl.style.display = 'inline-block'
    statusTimerEl.textContent = '0.0s'
  }

  analysisTimerInterval = setInterval(() => {
    const elapsedSec = ((performance.now() - analysisStartTime) / 1000).toFixed(1) + 's'
    if (statusTimerEl) statusTimerEl.textContent = elapsedSec
  }, 100)
}

function stopAnalysisTimer () {
  if (analysisTimerInterval) {
    clearInterval(analysisTimerInterval)
    analysisTimerInterval = null
  }
  const statusTimerEl = document.getElementById('status-timer')
  if (statusTimerEl && analysisStartTime > 0) {
    const wallElapsed = ((performance.now() - analysisStartTime) / 1000).toFixed(1) + 's'
    statusTimerEl.textContent = wallElapsed
    statusTimerEl.style.display = 'inline-block'
  }
}

// DOM Elements
const fileInput = document.getElementById('file-input')
const dropzone = document.getElementById('dropzone')
const dropzoneText = document.getElementById('dropzone-text')
const dropzoneHint = document.getElementById('dropzone-hint')
const statusDot = document.getElementById('status-dot')
const statusText = document.getElementById('status-text')
const progressBar = document.getElementById('progress-bar')
const progressFill = document.getElementById('progress-fill')
const unitSelect = document.getElementById('unit-select')
const paletteSelect = document.getElementById('palette-select')
const pointSizeSlider = document.getElementById('point-size-slider')
const pointSizeVal = document.getElementById('point-size-val')
const robustCheckbox = document.getElementById('robust-contrast')
const showHeatmapCheckbox = document.getElementById('show-heatmap')
const showUnassignedCheckbox = document.getElementById('show-unassigned')
const gridPitchInput = document.getElementById('grid-pitch')
const shortCutoffInput = document.getElementById('short-cutoff')
const longCutoffInput = document.getElementById('long-cutoff')
const gaussianCheckbox = document.getElementById('gaussian-mesh')
const autofitLegendCheckbox = document.getElementById('autofit-legend')
const emptyState = document.getElementById('empty-state')
const resultsContainer = document.getElementById('results-container')
const reportPre = document.getElementById('report-pre')
const downloadBtn = document.getElementById('download-report-btn')
const themeBtn = document.getElementById('theme-btn')
const themeIconMoon = document.getElementById('theme-icon-moon')
const themeIconSun = document.getElementById('theme-icon-sun')

// 3D Planar Faces Elements & State
let activePatchIndex = 0
let currentViewMode = '3d-object' // '3d-object' | '3d-surface'
let previousViewMode = null
let pointCloudMarkerSize = 0.5
let currentZExaggeration = 1.0
let pointCloudViewer = null
let lastLoadedResult = null
let lastRenderedFaceKey = null
let lastViewportMode = null
const surfaceCameraMap = new Map()
const FACE_PALETTE = [
  '#c8102e', // Cardinal Red
  '#2563eb', // Royal Blue
  '#16a34a', // Emerald Green
  '#f59e0b', // Amber
  '#8b5cf6', // Violet
  '#06b6d4', // Cyan
  '#ec4899', // Pink
  '#10b981'  // Teal
]
const partNavBar = document.getElementById('part-nav-bar')
const partNavPills = document.getElementById('part-nav-pills')
const tabBtnFaces = document.getElementById('tab-btn-faces')
const tabBtnRep = document.getElementById('tab-btn-rep')
const facesTbody = document.getElementById('faces-tbody')

// KPI Card Elements
const kpiCardTitle = document.getElementById('kpi-card-title')
const kpiSvr = document.getElementById('kpi-svr')
const secLabel1 = document.getElementById('sec-label-1')
const secVal1 = document.getElementById('sec-val-1')
const secLabel2 = document.getElementById('sec-label-2')
const secVal2 = document.getElementById('sec-val-2')
const secLabel3 = document.getElementById('sec-label-3')
const secVal3 = document.getElementById('sec-val-3')
const secLabel4 = document.getElementById('sec-label-4')
const secVal4 = document.getElementById('sec-val-4')
const secLabel5 = document.getElementById('sec-label-5')
const secVal5 = document.getElementById('sec-val-5')


function getTheme () {
  return document.documentElement.getAttribute('data-theme') || 'dark'
}

function setTheme (theme) {
  document.documentElement.setAttribute('data-theme', theme)
  localStorage.setItem('isu-imse-theme', theme)
  if (themeBtn) {
    themeBtn.setAttribute(
      'title',
      theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'
    )
  }
  if (themeIconMoon && themeIconSun) {
    if (theme === 'dark') {
      themeIconSun.style.display = 'block'
      themeIconMoon.style.display = 'none'
    } else {
      themeIconSun.style.display = 'none'
      themeIconMoon.style.display = 'block'
    }
  }
  if (pointCloudViewer) {
    pointCloudViewer.setTheme(theme === 'dark')
  }
  if (currentResult) {
    updateActiveChart()
    const target =
      currentResult.is_3d &&
      activePatchIndex >= 0 &&
      currentResult.patches &&
      currentResult.patches[activePatchIndex]
        ? currentResult.patches[activePatchIndex]
        : currentResult
    renderVariogram(target)
  }
}

function initTheme () {
  const saved = localStorage.getItem('isu-imse-theme') || 'dark'
  setTheme(saved)
  if (themeBtn) {
    themeBtn.addEventListener('click', () => {
      const current = getTheme()
      setTheme(current === 'dark' ? 'light' : 'dark')
    })
  }
}

const dropzoneReplaceBtn = document.getElementById('dropzone-replace-btn')

function updateDropzoneFileDisplay (file, extraInfo) {
  if (!dropzone) return
  if (file) {
    dropzone.classList.add('has-file')
    const sizeMb = file.size / (1024 * 1024)
    const sizeStr =
      sizeMb >= 1.0
        ? sizeMb.toFixed(1) + ' MB'
        : (file.size / 1024).toFixed(0) + ' KB'
    if (dropzoneText) dropzoneText.textContent = file.name
    if (dropzoneHint) {
      dropzoneHint.textContent = extraInfo
        ? `${sizeStr} • ${extraInfo}`
        : sizeStr
    }
  } else {
    dropzone.classList.remove('has-file')
    if (dropzoneText) dropzoneText.textContent = 'Upload or Drag 3D Scan'
    if (dropzoneHint) dropzoneHint.textContent = 'PLY, PCD, STL, OBJ, CSV, XYZ'
  }
}

function updateOpenScanButton (fileName, ptsStr) {
  const openScanBtn = document.getElementById('open-scan-btn')
  if (!openScanBtn) return
  if (fileName) {
    openScanBtn.classList.add('occupied')
    openScanBtn.title = `Currently loaded: ${fileName}${ptsStr ? ` (${ptsStr})` : ''}. Click to open a different scan.`
    openScanBtn.innerHTML = `
      <svg class="icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
      <span class="scan-btn-filename">${fileName}</span>
      <span class="scan-btn-pts">${ptsStr ? `• ${ptsStr}` : ''}</span>
    `
  } else {
    openScanBtn.classList.remove('occupied')
    openScanBtn.title = 'Open 3D optical scan file (.ply, .pcd, .stl, .csv)'
    openScanBtn.innerHTML = `
      <svg class="icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
      <span id="open-scan-text">Open Scan</span>
    `
  }
}

function setProcessingUploadVisibility (isProcessing, fileName) {
  const openScanBtn = document.getElementById('open-scan-btn')
  const emptyStateEl = document.getElementById('empty-state')
  const loadingOverlay = document.getElementById('chart-loading-overlay')
  const loadingText = document.getElementById('chart-loading-text')
  const fileInputEl = document.getElementById('file-input')
  const benchmarksBtn = document.getElementById('benchmarks-btn')
  const benchmarksPopover = document.getElementById('benchmarks-popover')

  const exportBtnEl = document.getElementById('export-btn')
  const exportPopoverEl = document.getElementById('export-popover')
  const downloadBtnEl = document.getElementById('download-report-btn')

  if (isProcessing) {
    if (openScanBtn) openScanBtn.style.display = 'none'
    if (emptyStateEl) emptyStateEl.style.display = 'none'
    if (fileInputEl) fileInputEl.disabled = true
    if (benchmarksBtn) {
      benchmarksBtn.disabled = true
      benchmarksBtn.style.opacity = '0.35'
      benchmarksBtn.style.pointerEvents = 'none'
    }
    if (benchmarksPopover) benchmarksPopover.style.display = 'none'
    if (exportBtnEl) {
      exportBtnEl.disabled = true
      exportBtnEl.classList.remove('active')
    }
    if (exportPopoverEl) exportPopoverEl.style.display = 'none'
    if (downloadBtnEl) downloadBtnEl.disabled = true
    if (loadingOverlay) loadingOverlay.style.display = 'flex'
    if (loadingText) loadingText.textContent = fileName ? `Processing ${fileName}...` : 'Computing Metrology Surface...'
    const dockEl = document.getElementById('bottom-dock')
    if (dockEl) dockEl.style.display = 'none'
  } else {
    if (openScanBtn) openScanBtn.style.display = 'inline-flex'
    if (fileInputEl) fileInputEl.disabled = false
    if (benchmarksBtn) {
      benchmarksBtn.disabled = false
      benchmarksBtn.style.opacity = ''
      benchmarksBtn.style.pointerEvents = ''
    }
    if (exportBtnEl) {
      exportBtnEl.disabled = !currentResult
    }
    if (downloadBtnEl) {
      downloadBtnEl.disabled = !currentResult
    }
    if (loadingOverlay) loadingOverlay.style.display = 'none'
    if (!currentResult) {
      if (emptyStateEl) emptyStateEl.style.display = 'flex'
      const dockEl = document.getElementById('bottom-dock')
      if (dockEl) dockEl.style.display = 'none'
    }
  }
}

let progressInterval = null
let currentPercent = 0
let targetPercent = 0

let completeTimeout = null

function setProgress (percent, text) {
  if (completeTimeout) {
    clearTimeout(completeTimeout)
    completeTimeout = null
  }
  if (progressBar) progressBar.style.display = 'block'
  targetPercent = Math.min(100, Math.max(targetPercent, percent))
  if (statusText && text) statusText.textContent = text

  if (!progressInterval) {
    progressInterval = setInterval(() => {
      if (currentPercent < targetPercent) {
        const diff = targetPercent - currentPercent
        const step = Math.max(0.3, diff * 0.15)
        currentPercent = Math.min(targetPercent, currentPercent + step)
        if (progressFill) {
          progressFill.style.width = currentPercent.toFixed(1) + '%'
        }
      } else if (currentPercent >= targetPercent) {
        clearInterval(progressInterval)
        progressInterval = null
      }
    }, 25)
  }
}

function completeProgress (text) {
  targetPercent = 100
  if (statusText && text) statusText.textContent = text

  if (progressInterval) {
    clearInterval(progressInterval)
    progressInterval = null
  }

  // Smooth final animation to 100%
  currentPercent = 100
  if (progressFill) progressFill.style.width = '100%'

  if (completeTimeout) clearTimeout(completeTimeout)
  completeTimeout = setTimeout(() => {
    if (progressBar) {
      progressBar.style.display = 'none'
      currentPercent = 0
      targetPercent = 0
      if (progressFill) progressFill.style.width = '0%'
    }
    completeTimeout = null
  }, 450)
}

function resetProgress () {
  if (completeTimeout) {
    clearTimeout(completeTimeout)
    completeTimeout = null
  }
  if (progressInterval) {
    clearInterval(progressInterval)
    progressInterval = null
  }
  currentPercent = 0
  targetPercent = 0
  if (progressBar) progressBar.style.display = 'none'
  if (progressFill) progressFill.style.width = '0%'
}

let isAnalyzing = false
let currentAnalysisId = 0
const errorBanner = document.getElementById('error-banner')
const errorBannerBadge = document.getElementById('error-banner-badge')
const errorBannerLabel = document.getElementById('error-banner-label')
const errorBannerMessage = document.getElementById('error-banner-message')
const errorBannerActions = document.getElementById('error-banner-actions')
const errorActionBtn = document.getElementById('error-action-btn')
const errorBannerClose = document.getElementById('error-banner-close')

function hideErrorBanner () {
  if (errorBanner) errorBanner.style.display = 'none'
}

if (errorBannerClose) {
  errorBannerClose.addEventListener('click', hideErrorBanner)
}

function showErrorBanner (badgeText, labelText, message, suggestedPitch) {
  if (!errorBanner) return
  if (errorBannerBadge) errorBannerBadge.textContent = badgeText || 'NOTICE'
  if (errorBannerLabel) errorBannerLabel.textContent = labelText || 'Status:'
  if (errorBannerMessage) errorBannerMessage.textContent = message || ''

  if (suggestedPitch && errorBannerActions && errorActionBtn) {
    errorBannerActions.style.display = 'flex'
    errorActionBtn.textContent = `Set Δx = ${suggestedPitch} mm & Retry`
    errorActionBtn.onclick = () => {
      hideErrorBanner()
      if (gridPitchInput) {
        gridPitchInput.value = suggestedPitch.toString()
        updateSettingsResetBtn()
      }
      const panel = document.getElementById('standards-panel')
      if (panel) panel.open = true
      if (selectedFile) {
        startAnalysis(selectedFile)
      }
    }
  } else if (errorBannerActions) {
    errorBannerActions.style.display = 'none'
  }
  errorBanner.style.display = 'flex'
}

let workerRuntimeReady = false

function initWorker () {
  const workerUrl = 'worker.js' + (window.location.search ? window.location.search + '&t=' : '?t=') + Date.now()
  worker = new Worker(workerUrl)

  worker.onmessage = function (e) {
    const { type, text, percent, data, error, analysisId, mode, suggestedPitch, isDensitySparsity } = e.data

    if (type === 'status') {
      if (statusText) statusText.textContent = text
      if (isAnalyzing && progressBar) {
        setProgress(Math.max(currentPercent, 22), text)
      }
    } else if (type === 'ready') {
      workerRuntimeReady = true
      if (currentResult) return
      if (statusDot && statusDot.className !== 'status-dot analyzing') {
        statusDot.className = 'status-dot ready'
      }
      if (statusText && !selectedFile) {
        statusText.textContent = mode === 'local'
          ? 'Local Engine Ready (Live svr-roughness)'
          : 'Browser Runtime Ready'
      }
      if (selectedFile && !currentResult && !isAnalyzing) {
        startAnalysis(selectedFile)
      }
    } else if (type === 'analysis_start') {
      if (analysisId && analysisId !== currentAnalysisId) return
      startAnalysisTimer()
    } else if (type === 'progress') {
      if (statusDot) statusDot.className = 'status-dot analyzing'
      setProgress(percent, text)
    } else if (type === 'result') {
      if (analysisId && analysisId !== currentAnalysisId) {
        console.warn('Ignoring stale analysis result')
        return
      }
      isAnalyzing = false
      setProcessingUploadVisibility(false)
      if (statusDot) statusDot.className = 'status-dot ready'
      completeProgress('Ready')
      stopAnalysisTimer()
      hideErrorBanner()
      currentResult = data
      renderResults(data)
    } else if (type === 'error') {
      isAnalyzing = false
      setProcessingUploadVisibility(false)
      if (statusDot) statusDot.className = 'status-dot error'
      resetProgress()
      stopAnalysisTimer()
      if (resultsContainer) {
        resultsContainer.style.opacity = '1'
        resultsContainer.style.pointerEvents = 'auto'
      }
      const inspectorEl = document.getElementById('kpi-card')
      if (inspectorEl) {
        inspectorEl.style.opacity = '1'
        inspectorEl.style.pointerEvents = 'auto'
      }

      let cleanMsg = (error || '').replace(/^ValueError:\s*/i, '').replace(/^RuntimeError:\s*/i, '').trim()
      let sugg = suggestedPitch
      if (!sugg) {
        const m = cleanMsg.match(/--grid-mm\s+([0-9]+(?:\.[0-9]+)?)/)
        if (m) {
          try { sugg = parseFloat(m[1]) } catch (_) {}
        }
      }
      const isDensity = isDensitySparsity || cleanMsg.includes('contiguous surface area') || cleanMsg.includes('point spacing') || cleanMsg.includes('coarser than')

      if (isDensity) {
        const pitchVal = gridPitchInput ? gridPitchInput.value : '0.20'
        if (statusText) statusText.textContent = `Scan too sparse for ${pitchVal} mm grid (suggested: ${sugg || 'coarser'} mm)`
        let briefMsg = cleanMsg
        const mSpacing = cleanMsg.match(/spacing for this scan is ~([0-9.]+ mm(?: \([^)]+\))?)/)
        if (mSpacing) {
          briefMsg = `Scan point spacing is ~${mSpacing[1]}, too coarse for requested ${pitchVal} mm pitch.`
        }
        showErrorBanner('SPARSITY', 'Grid Pitch:', briefMsg, sugg)
      } else {
        if (statusText) statusText.textContent = 'Error: ' + cleanMsg
        showErrorBanner('ERROR', 'Engine:', cleanMsg, null)
      }
      console.error('Analysis error:', error)
    }
  }

  worker.onerror = function (err) {
    console.error('Worker error:', err)
    isAnalyzing = false
    setProcessingUploadVisibility(false)
    if (statusDot) statusDot.className = 'status-dot ready'
    resetProgress()
    stopAnalysisTimer()
    if (statusText) statusText.textContent = `Worker Error: ${err.message || 'Script execution failed'}`
  }
}

function handleFileSelect (file) {
  if (!file || isAnalyzing) return
  selectedFile = file
  activePatchIndex = 0

  // Hide upload option while processing
  setProcessingUploadVisibility(true, file.name)

  // Reset or sync sample dropdown: if this file was loaded as a sample scan, show it;
  // otherwise (uploaded user file), default dropdown to "Select…" since the scan isn't in there.
  const sampleSelect = document.getElementById('sample-select')
  if (sampleSelect) {
    if (file.isSampleScan) {
      sampleSelect.value = file.name
    } else {
      sampleSelect.selectedIndex = 0
      sampleSelect.value = ''
    }
  }

  // Update Dropzone filename and size
  updateDropzoneFileDisplay(file)

  // If previous results are displayed, subtly dim them to indicate active recalculation
  if (resultsContainer && resultsContainer.style.display !== 'none') {
    resultsContainer.style.opacity = '0.45'
    resultsContainer.style.pointerEvents = 'none'
  }
  const inspectorEl = document.getElementById('kpi-card')
  if (inspectorEl && inspectorEl.style.display !== 'none') {
    inspectorEl.style.opacity = '0.45'
    inspectorEl.style.pointerEvents = 'none'
  }

  resetProgress()
  hideErrorBanner()
  setProgress(2, `Loading ${file.name}...`)

  startAnalysis(file)
}

async function startAnalysis (file) {
  hideErrorBanner()
  isAnalyzing = true
  setProcessingUploadVisibility(true, file.name)
  const thisAnalysisId = ++currentAnalysisId
  if (analysisTimerInterval) {
    clearInterval(analysisTimerInterval)
    analysisTimerInterval = null
  }
  const statusTimerEl = document.getElementById('status-timer')
  if (statusTimerEl) statusTimerEl.style.display = 'none'
  if (statusDot) statusDot.className = 'status-dot analyzing'
  setProgress(4, `Reading ${file.name}...`)

  const arrayBuffer = await file.arrayBuffer()

  if (!workerRuntimeReady) {
    setProgress(6, 'Initializing Python runtime & numerical packages...')
  } else {
    setProgress(6, 'Transferring scan data to metrology engine...')
  }
  worker.postMessage(
    {
      type: 'analyze',
      payload: {
        fileData: arrayBuffer,
        fileName: file.name,
        grid_mm: parseFloat(gridPitchInput.value) || 0.2,
        short_cutoff_mm: parseFloat(shortCutoffInput.value) || 1.0,
        long_cutoff_mm: parseFloat(longCutoffInput.value) || 25.0,
        gaussian_mesh: gaussianCheckbox.checked,
        analysisId: thisAnalysisId
      }
    },
    [arrayBuffer]
  )
}

function formatValNum (valUm, unit) {
  if (typeof valUm !== 'number' || isNaN(valUm)) return '-'
  if (unit === 'mm') return (valUm / 1000.0).toFixed(3)
  if (unit === 'in') return (valUm / 25400.0).toFixed(4)
  return valUm.toFixed(1)
}

function formatVal (valUm, unit) {
  if (typeof valUm !== 'number' || isNaN(valUm)) return '-'
  const u = unit || 'µm'
  return `${formatValNum(valUm, unit)} ${u}`
}

function getWorstPatch (res) {
  if (!res || !res.patches || res.patches.length === 0) return null
  let worst = null
  let maxVal = -1
  for (let i = 0; i < res.patches.length; i++) {
    const p = res.patches[i]
    if (typeof p.svr_um === 'number' && p.svr_um > maxVal) {
      maxVal = p.svr_um
      worst = p
    }
  }
  return worst
}

let currentAbnormalityMode = 'all' // 'all' (Everything, default) | 'filtered' | 'only'

function getOverviewAbnormalityData (res) {
  if (!res || !res.patches || res.patches.length === 0) return res
  const allAbns = []
  let totalAbnArea = 0
  let totalArea = 0
  let weightedSvr = 0
  let weightedCleanSvr = 0

  res.patches.forEach(p => {
    const area = typeof p.area_mm2 === 'number' && p.area_mm2 > 0 ? p.area_mm2 : 1
    const baseSvr = typeof p.svr_um === 'number' ? p.svr_um : 0
    const cleanSvr = (typeof p.svr_clean_um === 'number' && Number.isFinite(p.svr_clean_um)) ? p.svr_clean_um : baseSvr
    totalArea += area
    weightedSvr += baseSvr * area
    weightedCleanSvr += cleanSvr * area
    if (Array.isArray(p.abnormalities) && p.abnormalities.length > 0) {
      allAbns.push(...p.abnormalities)
    }
    if (typeof p.abnormal_area_mm2 === 'number') {
      totalAbnArea += p.abnormal_area_mm2
    }
  })

  return {
    abnormalities: allAbns,
    svr_um: totalArea > 0 ? (weightedSvr / totalArea) : (res.area_weighted_svr_um || res.mean_svr_um || 0),
    svr_clean_um: totalArea > 0 ? (weightedCleanSvr / totalArea) : (res.area_weighted_svr_um || res.mean_svr_um || 0),
    abnormal_area_pct: totalArea > 0 ? (totalAbnArea / totalArea) * 100.0 : 0
  }
}

function renderComparatorsTable (comps) {
  const compTbody = document.getElementById('comparator-tbody')
  if (!compTbody) return
  compTbody.innerHTML = ''
  const c = comps || {}
  const rows = [
    { std: 'SCRATA (A802)', rating: c['SCRATA (A802)'] || c['SCRATA (ASTM A802)'] || c['SCRATA'] || 'N/A' },
    { std: 'GAR C-9', rating: c['GAR C-9'] || 'N/A' },
    { std: 'ACI SIS', rating: c['ACI SIS'] || c['ACI SIS-1'] || 'N/A' }
  ]
  rows.forEach(r => {
    const tr = document.createElement('tr')
    tr.innerHTML = `<td>${r.std}</td><td>${r.rating}</td>`
    compTbody.appendChild(tr)
  })
}

function updateAbnormalityCard (data, unit) {
  const card = document.getElementById('abnormality-card')
  if (!card) return

  const cleanSvrEl = document.getElementById('abnormality-clean-svr')
  const countEl = document.getElementById('abnormality-count')
  const areaEl = document.getElementById('abnormality-area')
  const breakdownRow = document.getElementById('abnormality-breakdown-row')
  const breakdownEl = document.getElementById('abnormality-breakdown')
  const cleanRow = document.getElementById('abnormality-clean-svr-row')

  if (!data) {
    if (cleanSvrEl) cleanSvrEl.textContent = '-'
    if (countEl) countEl.textContent = '0'
    if (areaEl) areaEl.textContent = '0.0%'
    if (breakdownRow) breakdownRow.style.display = 'none'
    if (cleanRow) cleanRow.classList.remove('highlight-metric')
    return
  }

  const abnList = data.abnormalities || []
  const count = abnList.length
  const baseSvr = data.svr_um || (currentResult?.worst_svr_um || 0)
  const cleanSvr = (typeof data.svr_clean_um === 'number' && Number.isFinite(data.svr_clean_um))
    ? data.svr_clean_um
    : baseSvr

  if (cleanSvrEl) cleanSvrEl.textContent = formatVal(cleanSvr, unit)
  if (countEl) countEl.textContent = String(count)

  const areaPct = (typeof data.abnormal_area_pct === 'number') ? data.abnormal_area_pct : 0
  if (areaEl) areaEl.textContent = `${areaPct.toFixed(1)}%`

  const hasDiff = count > 0 && Math.abs(cleanSvr - baseSvr) > 0.001
  const isViewingFiltered = (currentAbnormalityMode === 'filtered' || currentAbnormalityMode === 'without')

  if (cleanRow) {
    cleanRow.classList.toggle('highlight-metric', isViewingFiltered && hasDiff)
  }

  if (count === 0) {
    if (breakdownRow) breakdownRow.style.display = 'none'
  } else {
    const protrusions = abnList.filter(a => a.kind === 'protrusion').length
    const depressions = abnList.filter(a => a.kind === 'depression').length
    const parts = []
    if (depressions > 0) parts.push(`${depressions} pit${depressions > 1 ? 's' : ''}`)
    if (protrusions > 0) parts.push(`${protrusions} scab${protrusions > 1 ? 's' : ''}`)

    if (breakdownRow && breakdownEl) {
      breakdownEl.textContent = parts.join(', ') || `${count} defects`
      breakdownRow.style.display = 'flex'
    }
  }
}

function updateKpiVerdictDisplay () {
  if (!currentResult) return
  const unit = unitSelect ? unitSelect.value : 'µm'
  const verdictUnitTag = document.getElementById('verdict-unit-tag')

  let activeData = null
  let faceLabel = ''
  if (currentResult.is_3d && activePatchIndex >= 0 && currentResult.patches && currentResult.patches[activePatchIndex]) {
    activeData = currentResult.patches[activePatchIndex]
    faceLabel = `Face ${activePatchIndex + 1} `
  } else if (currentResult.is_3d) {
    activeData = getWorstPatch(currentResult) || currentResult
    faceLabel = ''
  } else {
    activeData = currentResult
    faceLabel = ''
  }

  const baseSvr = activeData.svr_um || (currentResult.worst_svr_um || 0)

  // Primary title and number ALWAYS remain the primary S_VR measurement
  if (kpiCardTitle) {
    kpiCardTitle.innerHTML = `${faceLabel}Surface Roughness (S<sub>vr</sub>)`
  }

  if (kpiSvr) {
    kpiSvr.textContent = formatValNum(baseSvr, unit)
    if (verdictUnitTag) verdictUnitTag.innerHTML = (unit === 'mm' ? 'mm' : (unit === 'in' ? 'in' : '&micro;m'))
  }
}

function setAbnormalityMode (mode) {
  currentAbnormalityMode = mode || 'all'

  // 1. Update WebGL PointCloudViewer
  if (pointCloudViewer && typeof pointCloudViewer.setAbnormalityMode === 'function') {
    pointCloudViewer.setAbnormalityMode(currentAbnormalityMode)
  }

  // 2. Update 3D Topography (Plotly) view if currently active
  if (currentResult && currentViewMode === '3d-surface') {
    const target = (currentResult.is_3d && activePatchIndex >= 0 && currentResult.patches && currentResult.patches[activePatchIndex])
      ? currentResult.patches[activePatchIndex]
      : currentResult
    render3DSurface(target)
  }

  // 3. Update Inspector KPI Card
  updateKpiVerdictDisplay()

  // 4. Update row highlights in Abnormality Card
  const activeData = (currentResult && currentResult.is_3d && activePatchIndex >= 0 && currentResult.patches && currentResult.patches[activePatchIndex])
    ? currentResult.patches[activePatchIndex]
    : getOverviewAbnormalityData(currentResult)
  const unit = unitSelect ? unitSelect.value : 'µm'
  updateAbnormalityCard(activeData, unit)

  // 5. Sync Viewport HUD toggle buttons
  document.querySelectorAll('#abn-view-stops .abn-view-stop').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-mode') === currentAbnormalityMode)
  })
}

function renderResults (res) {
  currentResult = res
  currentAbnormalityMode = 'all'
  if (pointCloudViewer && typeof pointCloudViewer.setAbnormalityMode === 'function') {
    pointCloudViewer.setAbnormalityMode('all')
  }
  document.querySelectorAll('#abn-view-stops .abn-view-stop').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-mode') === 'all')
  })
  surfaceCameraMap.clear()
  lastRenderedFaceKey = null
  if (emptyState) emptyState.style.display = 'none'
  if (resultsContainer) {
    resultsContainer.style.display = 'block'
    resultsContainer.style.opacity = '1'
    resultsContainer.style.pointerEvents = 'auto'
  }

  const inspectorEl = document.getElementById('kpi-card')
  if (inspectorEl) {
    inspectorEl.style.display = 'flex'
    inspectorEl.style.opacity = '1'
    inspectorEl.style.pointerEvents = 'auto'
  }
  const hudEl = document.getElementById('viewport-hud')
  if (hudEl) hudEl.style.display = 'flex'
  const dockEl = document.getElementById('bottom-dock')
  const hasReport = !!(res && res.report_text && res.report_text.trim())
  const hasFaces = !!(res && res.is_3d && res.patches && res.patches.length > 0)
  if (dockEl) dockEl.style.display = (hasReport || hasFaces) ? 'flex' : 'none'
  const exportBtnEl = document.getElementById('export-btn')
  if (exportBtnEl) exportBtnEl.disabled = false

  const fileName = res.effective_name || (selectedFile ? selectedFile.name : 'scan')
  const totalPoints = res.total_points || res.processed_points || 0

  updateOpenScanButton(fileName, `${totalPoints.toLocaleString()} pts`)

  const unitTag = document.getElementById('verdict-unit-tag')
  if (unitTag && unitSelect) {
    unitTag.textContent = unitSelect.value || 'µm'
  }

  updateDropzoneFileDisplay(
    selectedFile,
    `${totalPoints.toLocaleString()} pts`
  )

  // Report text
  if (reportPre) reportPre.textContent = res.report_text || ''

  if (res.is_gated) {
    renderGatedScan(res)
    return
  }

  hideErrorBanner()

  if (res.is_3d && res.patches && res.patches.length > 0) {
    render3DFaces(res)
  } else {
    renderSingleSurface(res)
  }
}

function renderGatedScan (res) {
  const reason = (res.gating_reasons && res.gating_reasons.length > 0)
    ? res.gating_reasons.join('; ')
    : 'Scan quality did not meet ASTM WK92969 metrological criteria.'
  showErrorBanner('GATED', res.quality_status || 'Quality Gate:', reason)

  const dockEl = document.getElementById('bottom-dock')
  if (dockEl) {
    dockEl.style.display = 'flex'
    dockEl.classList.add('expanded')
  }
  if (tabBtnFaces) tabBtnFaces.style.display = 'none'
  if (tabBtnRep) {
    tabBtnRep.style.display = 'inline-block'
    tabBtnRep.click()
  }

  if (kpiCardTitle) kpiCardTitle.innerHTML = 'Scan Metrology Status'
  if (kpiSvr) kpiSvr.textContent = 'GATED'
  const verdictUnitTag = document.getElementById('verdict-unit-tag')
  if (verdictUnitTag) verdictUnitTag.textContent = ''
  if (secLabel1) secLabel1.innerHTML = 'Status'
  if (secVal1) secVal1.textContent = res.quality_status || 'GATED'
  if (secLabel2) secLabel2.innerHTML = 'Coverage'
  if (secVal2) secVal2.textContent = '0.0%'
  if (secLabel3) secLabel3.innerHTML = 'Assigned Points'
  if (secVal3) secVal3.textContent = '0 pts'
  if (secLabel4) secLabel4.innerHTML = 'Total Points'
  if (secVal4) secVal4.textContent = `${(res.total_points || 0).toLocaleString()} pts`
  if (secLabel5) secLabel5.innerHTML = 'Gating Reason'
  if (secVal5) secVal5.textContent = reason

  const overlay = document.getElementById('chart-loading-overlay')
  if (overlay) overlay.style.display = 'none'
}

function render3DFaces (res) {
  const unit = unitSelect ? unitSelect.value : 'µm'
  const dockEl = document.getElementById('bottom-dock')
  if (dockEl) {
    dockEl.classList.add('expanded')
  }
  const patchCount = res.patches ? res.patches.length : 0
  if (tabBtnFaces) {
    tabBtnFaces.style.display = 'inline-block'
    tabBtnFaces.textContent = `Faces (${patchCount})`
  }
  const hasReport = !!(res && res.report_text && res.report_text.trim())
  if (tabBtnRep) {
    tabBtnRep.style.display = hasReport ? 'inline-block' : 'none'
    tabBtnRep.textContent = 'Metrology Report'
  }

  // Ensure Faces tab is active
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'))
  document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'))
  if (tabBtnFaces) {
    tabBtnFaces.classList.add('active')
    tabBtnFaces.style.display = 'inline-block'
    tabBtnFaces.textContent = `Faces (${patchCount})`
  }
  const tabFacesContent = document.getElementById('tab-faces')
  if (tabFacesContent) tabFacesContent.classList.add('active')

  // Find governing/worst face
  const worstPatch = getWorstPatch(res)

  // Render Target Navigation Tabs (All + N Faces)
  if (partNavPills) {
    partNavPills.innerHTML = ''

    // 1. All Tab
    const overviewPill = document.createElement('div')
    overviewPill.className = `part-pill ${activePatchIndex === -1 ? 'active' : ''}`
    overviewPill.setAttribute('data-target', 'overview')
    overviewPill.innerHTML = `<span>All</span>`
    overviewPill.addEventListener('click', () => {
      selectOverview()
    })
    partNavPills.appendChild(overviewPill)

    // 2. Individual Face Tabs (Faces 1..N)
    res.patches.forEach((patch, idx) => {
      const pill = document.createElement('div')
      pill.className = `part-pill ${idx === activePatchIndex ? 'active' : ''}`
      pill.setAttribute('data-patch-idx', idx)

      const color = FACE_PALETTE[idx % FACE_PALETTE.length]
      const typeLabel = curvedBadgeHtml(patch)

      pill.innerHTML = `
        <span class="part-pill-swatch" style="background:${color};"></span>
        <span>${patch.name}</span>
        ${typeLabel}
      `
      pill.addEventListener('click', () => {
        selectFace(idx)
      })
      partNavPills.appendChild(pill)
    })
  }

  // Render Table in tab-faces with rows (Individual Faces)
  if (facesTbody) {
    facesTbody.innerHTML = ''

    // Rows 1..N: Individual Faces
    res.patches.forEach((patch, idx) => {
      const tr = document.createElement('tr')
      tr.className = idx === activePatchIndex ? 'active-row' : ''
      tr.setAttribute('data-patch-idx', idx)

      const scrataRating = patch.comparators?.['SCRATA (A802)'] || patch.comparators?.['SCRATA (ASTM A802)'] || patch.comparators?.['SCRATA'] || 'N/A'
      const dims = patch.dims_mm ? `${patch.dims_mm[0]} × ${patch.dims_mm[1]} mm` : '-'
      const area = patch.area_mm2 ? `${patch.area_mm2.toLocaleString()} mm²` : '-'
      const color = FACE_PALETTE[idx % FACE_PALETTE.length]
      const typeBadge = curvedBadgeHtml(patch)

      tr.innerHTML = `
        <td><span class="part-pill-swatch" style="background:${color}; margin-right:6px; display:inline-block;"></span><strong>${patch.name}</strong>${typeBadge}</td>
        <td>${dims}</td>
        <td>${area}</td>
        <td><strong>${formatVal(patch.svr_um, unit)}</strong></td>
        <td>${scrataRating}</td>
        <td style="text-align: right;">
          <button type="button" class="row-inspect-btn face-inspect-btn" data-patch-idx="${idx}" title="Inspect ${patch.name} Topography" aria-label="Inspect ${patch.name}">
            <svg class="icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          </button>
        </td>
      `
      const inspectBtn = tr.querySelector('.face-inspect-btn')
      if (inspectBtn) {
        inspectBtn.addEventListener('click', e => {
          e.stopPropagation()
          selectFace(idx, { forceTopography: true })
        })
      }

      tr.addEventListener('click', () => {
        handleTableRowClick(idx)
      })
      facesTbody.appendChild(tr)
    })
  }

  // Start in Part Overview with 3D point cloud scan visible first
  currentViewMode = '3d-object'
  selectOverview({ resetCamera: true })

  // Warm up surface point grids in idle time so face switching is instant
  const warmRobust = robustCheckbox ? robustCheckbox.checked : true
  const warmUp = () => {
    if (res.patches) {
      res.patches.forEach(p => getOrExtractSurfaceData(p, unit, warmRobust))
    }
  }
  if (window.requestIdleCallback) {
    window.requestIdleCallback(warmUp)
  } else {
    setTimeout(warmUp, 60)
  }
}

function curvedBadgeHtml (patch) {
  if (patch.patch_type !== 'curved' && patch.patch_type !== 'curved_macro') return ''
  const r = patch.mean_radius_mm ? ` R${Math.round(patch.mean_radius_mm)}` : ''
  return `<span class="badge" style="font-size: 10px; margin-left: 4px; padding: 1px 4px; background: rgba(59, 130, 246, 0.15); color: #3b82f6;">Curved${r}</span>`
}

function updateTableRowHighlight (index) {
  if (!facesTbody) return
  const rows = facesTbody.querySelectorAll('tr')
  rows.forEach(r => {
    const isRowActive = index >= 0 && r.getAttribute('data-patch-idx') === String(index)
    r.classList.toggle('active-row', isRowActive)
    const inspectBtn = r.querySelector('.face-inspect-btn')
    if (inspectBtn) {
      inspectBtn.classList.toggle('active', isRowActive && currentViewMode === '3d-surface')
    }
  })
}

function handleTableRowClick (idx) {
  if (!currentResult) return

  if (idx === -1) {
    selectOverview({ resetCamera: true })
    return
  }

  if (!currentResult.patches || !currentResult.patches[idx]) return

  // If inspecting this face in 3D topography, clicking the row first exits magnifying glass
  if (idx === activePatchIndex && currentViewMode === '3d-surface') {
    selectFace(idx, { forceObject: true })
    return
  }

  // Clicking the currently selected face again returns to Part Overview
  if (idx === activePatchIndex) {
    selectOverview({ resetCamera: true })
    return
  }

  selectFace(idx)
}

function selectOverview (options = {}) {
  if (!currentResult) return
  activePatchIndex = -1
  currentViewMode = '3d-object' // Whole part is ALWAYS 3D Model!
  const unit = unitSelect ? unitSelect.value : 'µm'
  const res = currentResult

  // Update pills active class
  if (partNavPills) {
    const pills = partNavPills.querySelectorAll('.part-pill')
    pills.forEach(p => {
      p.classList.toggle('active', p.getAttribute('data-target') === 'overview')
    })
  }

  // Update table rows active class
  if (!options || !options.keepHighlight) {
    updateTableRowHighlight(-1)
  }

  // Find worst face metadata for description
  const worstPatch = getWorstPatch(res)

  // Populate Right KPI Card in Part Overview Mode
  updateKpiVerdictDisplay()

  if (secLabel1) secLabel1.innerHTML = 'Arithmetic Mean (S<sub>a</sub>)'
  if (secVal1) secVal1.textContent = worstPatch ? formatVal(worstPatch.sa_um, unit) : '-'
  if (secLabel2) secLabel2.innerHTML = 'Root Mean Square (S<sub>q</sub>)'
  if (secVal2) secVal2.textContent = worstPatch ? formatVal(worstPatch.sq_um, unit) : '-'
  if (secLabel3) secLabel3.innerHTML = 'Worst Face S<sub>vr</sub>'
  if (secVal3) secVal3.textContent = formatVal(res.worst_svr_um || (worstPatch ? worstPatch.svr_um : 0), unit)
  if (secLabel4) secLabel4.innerHTML = 'Area-Weighted S<sub>vr</sub>'
  if (secVal4) secVal4.textContent = formatVal(res.area_weighted_svr_um || res.mean_svr_um || 0, unit)
  if (secLabel5) secLabel5.innerHTML = 'Part Coverage'
  if (secVal5) secVal5.textContent = typeof res.part_coverage_pct === 'number' ? `${res.part_coverage_pct.toFixed(1)}%` : `${(res.assigned_points || res.total_points || res.processed_points || 0).toLocaleString()} pts`

  updateAbnormalityCard(getOverviewAbnormalityData(res), unit)
  renderComparatorsTable(worstPatch?.comparators || res.comparators)

  if (pointCloudViewer) {
    pointCloudViewer.setActivePatch(-1)
    if (options && options.resetCamera) {
      pointCloudViewer.setCameraView('iso')
    }
  }

  // Render 3D Part View & Variogram for overview
  updateActiveChart()
  renderVariogram(res)
}

function selectFace (index, options = {}) {
  if (!currentResult) return
  if (!currentResult.is_3d) {
    activePatchIndex = 0
    currentViewMode = options.forceTopography ? '3d-surface' : (options.viewMode || currentViewMode || '3d-surface')
    updateTableRowHighlight(0)
    updateActiveChart()
    renderVariogram(currentResult)
    return
  }
  if (!currentResult.patches || !currentResult.patches[index]) return
  activePatchIndex = index
  if (options.forceTopography) {
    currentViewMode = '3d-surface'
  } else if (options.forceObject) {
    currentViewMode = '3d-object'
  } else if (!options.keepViewMode && currentViewMode !== '3d-surface') {
    currentViewMode = '3d-object'
  }
  const patch = currentResult.patches[index]
  const unit = unitSelect ? unitSelect.value : 'µm'

  // Update pills active class
  if (partNavPills) {
    const pills = partNavPills.querySelectorAll('.part-pill')
    pills.forEach((p, i) => {
      if (p.getAttribute('data-target') === 'overview') {
        p.classList.toggle('active', false)
      } else {
        p.classList.toggle('active', p.getAttribute('data-patch-idx') === String(index))
      }
    })
  }

  // Update table rows active class
  updateTableRowHighlight(index)

  // Populate Right KPI Card in Face Deep-Dive Mode
  updateKpiVerdictDisplay()

  if (secLabel1) secLabel1.innerHTML = 'Arithmetic Mean (S<sub>a</sub>)'
  if (secVal1) secVal1.textContent = formatVal(patch.sa_um, unit)
  if (secLabel2) secLabel2.innerHTML = 'Root Mean Square (S<sub>q</sub>)'
  if (secVal2) secVal2.textContent = formatVal(patch.sq_um, unit)
  if (secLabel3) secLabel3.innerHTML = 'Face Dimensions'
  if (secVal3) secVal3.textContent = patch.dims_mm ? `${patch.dims_mm[0]} × ${patch.dims_mm[1]} mm` : '-'
  if (secLabel4) secLabel4.innerHTML = 'Surface Area'
  if (secVal4) secVal4.textContent = patch.area_mm2 ? `${patch.area_mm2.toLocaleString()} mm²` : '-'
  if (secLabel5) secLabel5.innerHTML = 'Active Points'
  if (secVal5) secVal5.textContent = `${(patch.point_count || patch.processed_points || 0).toLocaleString()} pts`

  updateAbnormalityCard(patch, unit)
  renderComparatorsTable(patch.comparators)

  // Set active patch in viewer and align camera to face
  if (pointCloudViewer) {
    pointCloudViewer.setActivePatch(index)
    if (!options.keepCamera) {
      pointCloudViewer.alignToFace(index)
    }
  }

  // Render corner 3D shape thumbnail & Variogram
  renderShapeMiniPreview()
  renderVariogram(patch)

  // Switch to Topography view for this face
  updateActiveChart()
}

function renderSingleSurface (res) {
  const unit = unitSelect ? unitSelect.value : 'µm'
  activePatchIndex = 0
  currentViewMode = '3d-surface' // Single surface is ALWAYS Face Topography!

  const dockEl = document.getElementById('bottom-dock')
  if (dockEl) {
    dockEl.classList.remove('expanded')
  }

  // Single surface scan (not 3D shape): NO surface / faces tab!
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'))
  document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'))
  if (tabBtnFaces) {
    tabBtnFaces.style.display = 'none'
    tabBtnFaces.classList.remove('active')
  }
  const tabFacesContent = document.getElementById('tab-faces')
  if (tabFacesContent) {
    tabFacesContent.classList.remove('active')
  }

  const hasReport = !!(res && res.report_text && res.report_text.trim())
  if (tabBtnRep) {
    tabBtnRep.style.display = hasReport ? 'inline-block' : 'none'
    tabBtnRep.textContent = 'Metrology Report'
    if (hasReport) {
      tabBtnRep.classList.add('active')
    } else {
      tabBtnRep.classList.remove('active')
    }
  }
  const tabRepContent = document.getElementById('tab-rep')
  if (tabRepContent) {
    if (hasReport) {
      tabRepContent.classList.add('active')
    } else {
      tabRepContent.classList.remove('active')
    }
  }
  if (!hasReport && dockEl) {
    dockEl.style.display = 'none'
  }

  if (facesTbody) {
    facesTbody.innerHTML = ''
  }

  const patchW = (res && typeof res.patch_width_mm === 'number') ? res.patch_width_mm : 0
  const patchH = (res && typeof res.patch_height_mm === 'number') ? res.patch_height_mm : 0

  // KPI Card
  updateKpiVerdictDisplay()

  if (secLabel1) secLabel1.innerHTML = 'Arithmetic Mean (S<sub>a</sub>)'
  if (secVal1) secVal1.textContent = formatVal(res.sa_um, unit)
  if (secLabel2) secLabel2.innerHTML = 'Root Mean Square (S<sub>q</sub>)'
  if (secVal2) secVal2.textContent = formatVal(res.sq_um, unit)
  if (secLabel3) secLabel3.innerHTML = 'Patch Dimensions'
  if (secVal3) secVal3.textContent = `${patchW.toFixed(1)} × ${patchH.toFixed(1)} mm`
  if (secLabel4) secLabel4.innerHTML = 'Surface Area'
  if (secVal4) secVal4.textContent = res.patch_area_mm2 ? `${res.patch_area_mm2.toLocaleString()} mm²` : `${(patchW * patchH).toLocaleString()} mm²`
  if (secLabel5) secLabel5.innerHTML = 'Active Points'
  if (secVal5) secVal5.textContent = `${(res.processed_points || 0).toLocaleString()} pts`

  updateAbnormalityCard(res, unit)
  renderComparatorsTable(res.comparators)

  updateActiveChart()
  renderVariogram(res)
  const previewWidget = document.getElementById('shape-mini-preview')
  if (previewWidget) previewWidget.style.display = 'none'
}

function updateActiveChart () {
  if (!currentResult) return

  if (currentResult.is_3d && (!currentViewMode || currentViewMode === '2d')) {
    currentViewMode = '3d-object'
  } else if (!currentResult.is_3d) {
    currentViewMode = '3d-surface'
  }

  if (lastViewportMode !== currentViewMode) {
    lastViewportMode = currentViewMode
    setDiscretePointSize(currentViewMode === '3d-surface' ? 2 : 1)
  }
  updateTableRowHighlight(activePatchIndex)

  const target =
    currentResult.is_3d &&
    currentResult.patches &&
    currentResult.patches[activePatchIndex]
      ? currentResult.patches[activePatchIndex]
      : currentResult

  const chartContainer = document.getElementById('chart-container')
  const pcCanvas = document.getElementById('pointcloud-canvas')
  const loadingOverlay = document.getElementById('chart-loading-overlay')

  // Show/hide appropriate viewer element and dispatch render
  const zScaleGroup = document.getElementById('z-scale-group')
  const zScaleSep = document.getElementById('z-scale-sep')
  if (currentViewMode === '3d-object') {
    if (zScaleGroup) zScaleGroup.style.display = 'none'
    if (zScaleSep) zScaleSep.style.display = 'none'
    if (chartContainer) chartContainer.style.display = 'none'
    if (loadingOverlay) loadingOverlay.style.display = 'none'
    if (pcCanvas) pcCanvas.style.display = 'block'
    render3DObject(currentResult)
    if (pointCloudViewer) {
      if (currentResult.is_3d && activePatchIndex >= 0) {
        pointCloudViewer.setActivePatch(activePatchIndex)
      } else {
        pointCloudViewer.setActivePatch(-1)
      }
      pointCloudViewer.resize()
    }
    updateAllViewColorbar()
  } else {
    if (zScaleGroup) zScaleGroup.style.display = 'flex'
    if (zScaleSep) zScaleSep.style.display = 'block'
    updateAllViewColorbar()
    const kpiCardElem = document.getElementById('kpi-card')
    const chartCardElem = document.querySelector('.chart-card')
    const targetHeight = Math.max(
      580,
      kpiCardElem ? (kpiCardElem.offsetHeight - 16) : 580,
      chartCardElem ? (chartCardElem.offsetHeight - 16) : 580
    )
    if (chartContainer) {
      chartContainer.style.height = `${targetHeight}px`
      chartContainer.style.display = 'block'
    }
    if (pcCanvas) pcCanvas.style.display = 'none'
    if (loadingOverlay) loadingOverlay.style.display = 'flex'
    render3DSurface(target)
  }

  // Render corner 3D shape mini-map orientation preview when inspecting a face
  renderShapeMiniPreview()
}

function renderShapeMiniPreview () {
  const previewWidget = document.getElementById('shape-mini-preview')
  const canvas = document.getElementById('mini-preview-canvas')
  if (!previewWidget || !canvas) return

  // Show whenever an individual face is selected in multi-face parts
  if (!currentResult || !currentResult.is_3d || !currentResult.patches || currentResult.patches.length <= 1 || activePatchIndex < 0) {
    previewWidget.style.display = 'none'
    return
  }

  previewWidget.style.display = 'block'
  const activeColor = FACE_PALETTE[activePatchIndex % FACE_PALETTE.length] || '#2563eb'

  const ctx = canvas.getContext('2d')
  if (!ctx) return

  const dpr = window.devicePixelRatio || 1
  const w = canvas.clientWidth || 200
  const h = canvas.clientHeight || 85
  if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
    canvas.width = Math.floor(w * dpr)
    canvas.height = Math.floor(h * dpr)
  }

  ctx.save()
  ctx.scale(dpr, dpr)
  ctx.clearRect(0, 0, w, h)

  const isDark = getTheme() === 'dark'

  // Calculate overall bounding box of 3D part
  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity

  currentResult.patches.forEach(p => {
    const pts = p.sample_points_3d || []
    pts.forEach(pt => {
      if (pt[0] < minX) minX = pt[0]; if (pt[0] > maxX) maxX = pt[0]
      if (pt[1] < minY) minY = pt[1]; if (pt[1] > maxY) maxY = pt[1]
      if (pt[2] < minZ) minZ = pt[2]; if (pt[2] > maxZ) maxZ = pt[2]
    })
  })

  const unassignedPts3d = currentResult.unassigned_points_3d || []
  unassignedPts3d.forEach(pt => {
    if (pt[0] < minX) minX = pt[0]; if (pt[0] > maxX) maxX = pt[0]
    if (pt[1] < minY) minY = pt[1]; if (pt[1] > maxY) maxY = pt[1]
    if (pt[2] < minZ) minZ = pt[2]; if (pt[2] > maxZ) maxZ = pt[2]
  })

  if (!isFinite(minX)) {
    ctx.restore()
    return
  }

  const cx = (minX + maxX) * 0.5
  const cy = (minY + maxY) * 0.5
  const cz = (minZ + maxZ) * 0.5
  const maxSpan = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 10)
  const scale = (Math.min(w, h) * 0.75) / maxSpan

  // Static clean isometric projection angles
  const theta = -Math.PI / 4
  const phi = Math.PI / 3.2
  const cosT = Math.cos(theta), sinT = Math.sin(theta)
  const cosP = Math.cos(phi), sinP = Math.sin(phi)

  function projectPoint (pt) {
    const dx = pt[0] - cx
    const dy = pt[1] - cy
    const dz = pt[2] - cz

    const rx = dx * cosT - dy * sinT
    const ry = dx * sinT + dy * cosT
    const pyRot = ry * cosP - dz * sinP
    const pzRot = ry * sinP + dz * cosP

    const screenX = rx * scale + w * 0.5
    const screenY = -pyRot * scale + h * 0.52
    return { x: screenX, y: screenY, depth: pzRot }
  }

  const MAX_MINI_PTS = 300
  function samplePts (arr) {
    if (!arr || arr.length <= MAX_MINI_PTS) return arr || []
    const step = Math.ceil(arr.length / MAX_MINI_PTS)
    const out = []
    for (let i = 0; i < arr.length; i += step) out.push(arr[i])
    return out
  }

  // Collect faces and depth sort
  const faceDrawOrder = []

  const showUnassigned = showUnassignedCheckbox ? showUnassignedCheckbox.checked : true
  if (showUnassigned && unassignedPts3d.length > 0) {
    const sampledU = samplePts(unassignedPts3d)
    const projUnassigned = sampledU.map(projectPoint)
    const avgDepthU = projUnassigned.reduce((acc, pt) => acc + pt.depth, 0) / projUnassigned.length
    faceDrawOrder.push({
      patch: null,
      idx: -1,
      isActive: false,
      points: projUnassigned,
      depth: avgDepthU
    })
  }

  currentResult.patches.forEach((p, idx) => {
    const pts = samplePts(p.sample_points_3d)
    if (pts.length === 0) return
    const projPts = pts.map(projectPoint)
    const avgDepth = projPts.reduce((acc, pt) => acc + pt.depth, 0) / projPts.length
    faceDrawOrder.push({
      patch: p,
      idx: idx,
      isActive: idx === activePatchIndex,
      points: projPts,
      depth: avgDepth
    })
  })

  // Sort back to front (active face drawn on top)
  faceDrawOrder.sort((a, b) => {
    if (a.isActive) return 1
    if (b.isActive) return -1
    return a.depth - b.depth
  })

  faceDrawOrder.forEach(item => {
    const pts = item.points
    if (pts.length === 0) return
    const isAct = item.isActive

    ctx.fillStyle = isAct
      ? activeColor
      : (isDark ? 'rgba(100, 116, 139, 0.40)' : 'rgba(148, 163, 184, 0.50)')

    const radius = isAct ? 1.6 : 1.0
    ctx.beginPath()
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i]
      ctx.moveTo(p.x + radius, p.y)
      ctx.arc(p.x, p.y, radius, 0, Math.PI * 2)
    }
    ctx.fill()
  })

  ctx.restore()
}

function rotateGrid90CW (grid, numRows, numCols) {
  const newRows = numCols
  const newCols = numRows
  const res = new Array(newRows)
  for (let r = 0; r < newRows; r++) {
    const newRow = new Array(newCols)
    for (let c = 0; c < newCols; c++) {
      const srcRow = grid[c]
      newRow[c] = (srcRow && srcRow[numCols - 1 - r] !== undefined) ? srcRow[numCols - 1 - r] : null
    }
    res[r] = newRow
  }
  return res
}

function ensureGrid2D (target) {
  if (!target) return
  if ((!target.grid_svr || !Array.isArray(target.grid_svr)) && target.grid_svr_f32 && target.grid_width && target.grid_height) {
    const f32 = target.grid_svr_f32
    const w = target.grid_width
    const h = target.grid_height
    const grid = new Array(h)
    for (let r = 0; r < h; r++) {
      const row = new Array(w)
      const offset = r * w
      for (let c = 0; c < w; c++) {
        const v = f32[offset + c]
        row[c] = isNaN(v) ? null : v
      }
      grid[r] = row
    }
    target.grid_svr = grid
  }
  if ((!target.grid_z || !Array.isArray(target.grid_z)) && target.grid_z_f32 && target.grid_width && target.grid_height) {
    const f32 = target.grid_z_f32
    const w = target.grid_width
    const h = target.grid_height
    const grid = new Array(h)
    for (let r = 0; r < h; r++) {
      const row = new Array(w)
      const offset = r * w
      for (let c = 0; c < w; c++) {
        const v = f32[offset + c]
        row[c] = isNaN(v) ? null : v
      }
      grid[r] = row
    }
    target.grid_z = grid
  }

  // Orient rectangular samples width-ways (landscape) by default
  const baseGrid = (target.grid_svr && Array.isArray(target.grid_svr) && target.grid_svr.length > 0)
    ? target.grid_svr
    : (target.grid_z && Array.isArray(target.grid_z) && target.grid_z.length > 0 ? target.grid_z : null)

  if (!target._gridRotated && baseGrid) {
    const h = baseGrid.length
    const w = baseGrid[0] ? baseGrid[0].length : 0
    if (h > w && w > 0) {
      target._gridRotated = true
      if (target.grid_svr && Array.isArray(target.grid_svr) && target.grid_svr.length === h) {
        target.grid_svr = rotateGrid90CW(target.grid_svr, h, w)
      }
      if (target.grid_z && Array.isArray(target.grid_z) && target.grid_z.length === h) {
        target.grid_z = rotateGrid90CW(target.grid_z, h, w)
      }
      if (target.grid_abnormal_mask && Array.isArray(target.grid_abnormal_mask) && target.grid_abnormal_mask.length === h) {
        target.grid_abnormal_mask = rotateGrid90CW(target.grid_abnormal_mask, h, w)
      }
      target.grid_width = h
      target.grid_height = w
      const pitch = typeof target.pitch_mm === 'number'
        ? target.pitch_mm
        : (typeof target.grid_z_pitch_mm === 'number' ? target.grid_z_pitch_mm : 0.2)
      target.origin_x = -((h - 1) * pitch) / 2
      target.origin_y = -((w - 1) * pitch) / 2
      if (typeof target.patch_width_mm === 'number' && typeof target.patch_height_mm === 'number') {
        const pw = target.patch_width_mm
        const ph = target.patch_height_mm
        target.patch_width_mm = Math.max(pw, ph)
        target.patch_height_mm = Math.min(pw, ph)
      }
      if (target.invalid_points_local && Array.isArray(target.invalid_points_local)) {
        target.invalid_points_local = target.invalid_points_local.map(pt => [pt[1], -pt[0], pt[2]])
      }
    }
  }
}

function getOrExtractSurfaceData (target, unit, robust) {
  if (!target) return null
  ensureGrid2D(target)
  const svrGrid = (target.grid_svr && Array.isArray(target.grid_svr) && target.grid_svr.length > 0)
    ? target.grid_svr
    : target.grid_z

  if (!svrGrid || !Array.isArray(svrGrid) || svrGrid.length === 0) return null

  let cached = target._extractedSurface
  if (cached && cached.unit === unit && cached.robust === robust && cached.zExaggeration === currentZExaggeration) {
    return cached
  }

  const originX = typeof target.origin_x === 'number' ? target.origin_x : 0
  const originY = typeof target.origin_y === 'number' ? target.origin_y : 0
  const pitch = typeof target.pitch_mm === 'number'
    ? target.pitch_mm
    : (typeof target.grid_z_pitch_mm === 'number' ? target.grid_z_pitch_mm : 0.2)

  const numRows = svrGrid.length
  const numCols = svrGrid[0] ? svrGrid[0].length : 0

  const zGrid = (target.grid_z && Array.isArray(target.grid_z) && target.grid_z.length > 0)
    ? target.grid_z
    : svrGrid

  const svrMultiplier = 1.0 // Svr roughness is strictly in µm per ASTM metrology standard
  const zMultiplier = 0.001 // µm to mm for 3D coordinates

  // Adaptive stride targeting ~35,000 actual valid surface points for crisp 3D topography
  const TARGET_VALID_PTS = 35000
  let validCount = 0
  for (let r = 0; r < numRows; r++) {
    const sRow = svrGrid[r]
    const zRow = zGrid[r]
    for (let c = 0; c < numCols; c++) {
      const zRaw = zRow ? zRow[c] : null
      const sRaw = sRow ? sRow[c] : null
      if (typeof zRaw === 'number' && !isNaN(zRaw) && typeof sRaw === 'number' && !isNaN(sRaw)) {
        validCount++
      }
    }
  }
  const stride = validCount > TARGET_VALID_PTS
    ? Math.max(1, Math.round(Math.sqrt(validCount / TARGET_VALID_PTS)))
    : 1

  const abnMask = target.grid_abnormal_mask
  const validX = []
  const validY = []
  const validZ = []
  const validZUm = []
  const validIntensity = []
  const validIsAbnormal = []
  const invalidX = []
  const invalidY = []
  const invalidZ = []

  let minVal = Infinity, maxVal = -Infinity
  let flatValues = robust ? [] : null

  for (let r = 0; r < numRows; r++) {
    const sRow = svrGrid[r]
    const zRow = zGrid[r]
    const yVal = originY + r * pitch
    const isSampleRow = (r % stride === 0)

    for (let c = 0; c < numCols; c++) {
      const zRaw = zRow ? zRow[c] : null
      const sRaw = sRow ? sRow[c] : null
      const xVal = originX + c * pitch

      const hasZ = typeof zRaw === 'number' && !isNaN(zRaw)
      const hasS = typeof sRaw === 'number' && !isNaN(sRaw)

      if (hasZ && hasS) {
        const isAbn = Boolean(abnMask && abnMask[r] && abnMask[r][c])
        const zMm = zRaw * zMultiplier * currentZExaggeration
        const sConverted = sRaw * svrMultiplier

        if (sConverted < minVal) minVal = sConverted
        if (sConverted > maxVal) maxVal = sConverted
        if (flatValues) flatValues.push(sConverted)
        if (isSampleRow && (c % stride === 0)) {
          validX.push(xVal)
          validY.push(yVal)
          validZ.push(zMm)
          validZUm.push(zRaw)
          validIntensity.push(sConverted)
          validIsAbnormal.push(isAbn)
        }
      } else if (hasZ && isSampleRow && (c % stride === 0)) {
        invalidX.push(xVal)
        invalidY.push(yVal)
        invalidZ.push(zRaw * zMultiplier * currentZExaggeration)
      }
    }
  }

  if (target.invalid_points_local && Array.isArray(target.invalid_points_local)) {
    const invStride = Math.max(1, Math.ceil(target.invalid_points_local.length / 5000))
    for (let i = 0; i < target.invalid_points_local.length; i += invStride) {
      const pt = target.invalid_points_local[i]
      if (Array.isArray(pt) && pt.length >= 3) {
        invalidX.push(pt[0])
        invalidY.push(pt[1])
        invalidZ.push(pt[2] * currentZExaggeration)
      }
    }
  }

  let cmin = isFinite(minVal) ? minVal : 0
  let cmax = isFinite(maxVal) ? maxVal : 1
  if (robust && flatValues && flatValues.length > 20) {
    flatValues.sort((a, b) => a - b)
    cmin = flatValues[Math.floor(flatValues.length * 0.02)]
    cmax = flatValues[Math.floor(flatValues.length * 0.98)]
  }
  if (cmax <= cmin) {
    cmax = cmin + 1.0
  }

  const res = { validX, validY, validZ, validZUm, validIntensity, validIsAbnormal, invalidX, invalidY, invalidZ, cmin, cmax, unit, robust, zExaggeration: currentZExaggeration, numRows, numCols, pitch, stride }
  target._extractedSurface = res
  return res
}

function getCurrentPlotlyCamera (container) {
  if (!container) return null
  if (container._fullLayout && container._fullLayout.scene) {
    const sc = container._fullLayout.scene
    if (sc._scene && typeof sc._scene.getCamera === 'function') {
      try {
        const cam = sc._scene.getCamera()
        if (cam && cam.eye) return cam
      } catch (e) {}
    }
    if (sc.camera && sc.camera.eye) {
      return sc.camera
    }
  }
  if (container.layout && container.layout.scene && container.layout.scene.camera) {
    return container.layout.scene.camera
  }
  return null
}

function computeFitScale (aspectY, contWidth, contHeight, targetFill = 0.80) {
  const w = contWidth || 900
  const h = contHeight || 600
  const contAspect = w / Math.max(1, h)
  const base = 2.1 * targetFill
  const scale = base * Math.min(contAspect, 1.0 / Math.max(0.1, aspectY))
  return +(Math.max(0.8, Math.min(3.2, scale))).toFixed(3)
}

function computeFitEyeDistance (aspectY, contWidth, contHeight, targetFill = 0.84) {
  const w = contWidth || 900
  const h = contHeight || 600
  const ar = w / Math.max(1, h)
  const distW = ar >= 1 ? (1.0 / (2 * targetFill * ar)) : (1.0 / (2 * targetFill))
  const distH = ar >= 1 ? (aspectY / (2 * targetFill)) : ((aspectY * ar) / (2 * targetFill))
  return +(Math.max(0.3, Math.min(2.0, Math.max(distW, distH)))).toFixed(4)
}

function render3DSurface (target) {
  if (!target) return

  const unit = unitSelect ? unitSelect.value : 'µm'
  const robust = robustCheckbox ? robustCheckbox.checked : false
  const palette = paletteSelect ? paletteSelect.value : 'Viridis'

  const extracted = getOrExtractSurfaceData(target, unit, robust)
  if (!extracted) {
    console.warn('render3DSurface: No surface grid available', target)
    const overlay = document.getElementById('chart-loading-overlay')
    if (overlay) overlay.style.display = 'none'
    return
  }

  const autofit = autofitLegendCheckbox ? autofitLegendCheckbox.checked : false
  const { validX, validY, validZ, validZUm, validIntensity, validIsAbnormal, invalidX, invalidY, invalidZ, numRows, numCols, pitch } = extracted
  const cmin = autofit ? extracted.cmin : 0.0
  const cmax = autofit ? extracted.cmax : 500.0

  const isDark = getTheme() === 'dark'
  const chartBg = isDark ? '#121318' : '#fbfbfd'
  const chartText = isDark ? '#9ca3af' : '#515154'
  const gridColor = isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.07)'

  const showHeatmap = showHeatmapCheckbox ? showHeatmapCheckbox.checked : true
  const faceColor = FACE_PALETTE[activePatchIndex >= 0 ? (activePatchIndex % FACE_PALETTE.length) : 0] || '#2563eb'
  const showUnassigned = showUnassignedCheckbox ? showUnassignedCheckbox.checked : true

  const xSpan = (numCols > 1 ? (numCols - 1) * pitch : 1)
  const ySpan = (numRows > 1 ? (numRows - 1) * pitch : 1)
  const aspectY = Math.max(0.2, Math.min(5.0, ySpan / Math.max(1e-3, xSpan)))

  let aspectZ = 0.22
  if (currentZExaggeration === 1) aspectZ = 0.05
  else if (currentZExaggeration === 10) aspectZ = 0.14
  else if (currentZExaggeration === 25) aspectZ = 0.24
  else if (currentZExaggeration === 50) aspectZ = 0.44
  else aspectZ = Math.max(0.02, Math.min(0.6, 0.24 * (currentZExaggeration / 25.0)))

  // Fill card vertically on 1st visit by matching right KPI card
  const kpiCardElem = document.getElementById('kpi-card')
  const chartCardElem = document.querySelector('.chart-card')
  const targetHeight = Math.max(
    580,
    kpiCardElem ? (kpiCardElem.offsetHeight - 16) : 580,
    chartCardElem ? (chartCardElem.offsetHeight - 16) : 580
  )

  const chartContainerElem = document.getElementById('chart-container')
  if (chartContainerElem) {
    chartContainerElem.style.height = `${targetHeight}px`
  }

  const contW = (chartCardElem && chartCardElem.clientWidth) || (chartContainerElem && chartContainerElem.clientWidth) || 900
  const contH = (chartContainerElem && chartContainerElem.clientHeight) || (chartCardElem && chartCardElem.clientHeight) || targetHeight || 600
  const fitScale = computeFitScale(aspectY, contW, contH)
  const fitEyeZ = computeFitEyeDistance(aspectY, contW, contH)

  const aerialCamera = {
    eye: { x: 0.0, y: 0.0001, z: fitEyeZ },
    up: { x: 0.0, y: 1.0, z: 0.0 },
    center: { x: 0, y: 0, z: 0 },
    projection: { type: 'orthographic' }
  }

  const defaultAspectratio = {
    x: fitScale,
    y: +(aspectY * fitScale).toFixed(3),
    z: +(aspectZ * fitScale).toFixed(3)
  }

  const scanId = currentResult
    ? (currentResult.effective_name || (selectedFile ? selectedFile.name : '') || currentAnalysisId)
    : currentAnalysisId
  const currentFaceKey = (currentResult && currentResult.is_3d && activePatchIndex >= 0)
    ? `patch_${activePatchIndex}`
    : 'single_surface'
  const sceneRevisionKey = `${scanId}_${currentAnalysisId}_${currentFaceKey}`

  // Preserve user camera orientation across actions on this face
  if (lastRenderedFaceKey && chartContainerElem) {
    const liveCam = getCurrentPlotlyCamera(chartContainerElem)
    if (liveCam && liveCam.eye) {
      surfaceCameraMap.set(lastRenderedFaceKey, {
        eye: { ...liveCam.eye },
        up: liveCam.up ? { ...liveCam.up } : { x: 0.0, y: 1.0, z: 0.0 },
        center: liveCam.center ? { ...liveCam.center } : { x: 0, y: 0, z: 0 },
        projection: liveCam.projection ? { ...liveCam.projection } : { type: 'orthographic' }
      })
    }
  }

  let cameraToUse = aerialCamera
  if (surfaceCameraMap.has(currentFaceKey)) {
    cameraToUse = surfaceCameraMap.get(currentFaceKey)
  }
  lastRenderedFaceKey = currentFaceKey

  const layout = {
    autosize: true,
    height: targetHeight,
    margin: { l: 20, r: 20, t: 20, b: 20 },
    hovermode: 'closest',
    hoverdistance: 3,
    uirevision: sceneRevisionKey,
    scene: {
      uirevision: sceneRevisionKey,
      xaxis: {
        title: { text: 'X (mm)', font: { size: 11, color: chartText } },
        color: chartText,
        gridcolor: gridColor,
        showbackground: false,
        showline: true,
        linecolor: isDark ? '#4b5563' : '#94a3b8',
        zeroline: false,
        nticks: 6,
        showspikes: false,
        tickfont: { size: 10, color: chartText }
      },
      yaxis: {
        title: { text: 'Y (mm)', font: { size: 11, color: chartText } },
        color: chartText,
        gridcolor: gridColor,
        showbackground: false,
        showline: true,
        linecolor: isDark ? '#4b5563' : '#94a3b8',
        zeroline: false,
        nticks: 6,
        showspikes: false,
        tickfont: { size: 10, color: chartText }
      },
      zaxis: {
        title: { text: '' },
        showticklabels: false,
        showbackground: false,
        showgrid: false,
        showline: false,
        zeroline: false,
        showspikes: false
      },
      aspectmode: 'manual',
      aspectratio: defaultAspectratio,
      camera: cameraToUse
    },
    plot_bgcolor: chartBg,
    paper_bgcolor: chartBg,
    showlegend: false,
    font: {
      family: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      color: chartText
    }
  }

  const config = {
    responsive: true,
    displayModeBar: false,
    displaylogo: false,
    plotGlPixelRatio: Math.min(1.5, window.devicePixelRatio || 1),
    scrollZoom: true,
    doubleClick: false
  }

  const traces = []

  if (currentAbnormalityMode === 'all') {
    traces.push({
      type: 'scatter3d',
      mode: 'markers',
      name: target.name || 'Face Points',
      showlegend: false,
      x: validX,
      y: validY,
      z: validZ,
      customdata: validZUm,
      marker: showHeatmap ? {
        size: pointCloudMarkerSize,
        color: validIntensity,
        colorscale: palette,
        cmin: cmin,
        cmax: cmax,
        cauto: false,
        showscale: false,
        opacity: 1.0
      } : {
        size: pointCloudMarkerSize,
        color: faceColor,
        showscale: false,
        opacity: 1.0
      },
      hovertemplate: showHeatmap
        ? `Surface X: %{x:.2f} mm<br>Surface Y: %{y:.2f} mm<br>Elevation Z: %{customdata:.1f} µm<br>Local Svr: %{marker.color:.1f} µm<extra></extra>`
        : `${target.name || 'Face'}<br>Surface X: %{x:.2f} mm<br>Surface Y: %{y:.2f} mm<br>Elevation Z: %{customdata:.1f} µm<extra></extra>`
    })
  } else {
    // Partition points into clean surface vs abnormalities
    const cleanX = [], cleanY = [], cleanZ = [], cleanZUm = [], cleanIntensity = []
    const abnX = [], abnY = [], abnZ = [], abnZUm = [], abnIntensity = []

    for (let i = 0; i < validX.length; i++) {
      if (validIsAbnormal && validIsAbnormal[i]) {
        abnX.push(validX[i])
        abnY.push(validY[i])
        abnZ.push(validZ[i])
        abnZUm.push(validZUm[i])
        abnIntensity.push(validIntensity[i])
      } else {
        cleanX.push(validX[i])
        cleanY.push(validY[i])
        cleanZ.push(validZ[i])
        cleanZUm.push(validZUm[i])
        cleanIntensity.push(validIntensity[i])
      }
    }

    if (currentAbnormalityMode === 'filtered' || currentAbnormalityMode === 'without') {
      // 1. Filtered surface in full vibrant heatmap
      traces.push({
        type: 'scatter3d',
        mode: 'markers',
        name: 'Filtered Surface',
        showlegend: false,
        x: cleanX,
        y: cleanY,
        z: cleanZ,
        customdata: cleanZUm,
        marker: showHeatmap ? {
          size: pointCloudMarkerSize,
          color: cleanIntensity,
          colorscale: palette,
          cmin: cmin,
          cmax: cmax,
          cauto: false,
          showscale: false,
          opacity: 1.0
        } : {
          size: pointCloudMarkerSize,
          color: faceColor,
          showscale: false,
          opacity: 1.0
        },
        hovertemplate: showHeatmap
          ? `Surface X: %{x:.2f} mm<br>Surface Y: %{y:.2f} mm<br>Elevation Z: %{customdata:.1f} µm<br>Local Svr: %{marker.color:.1f} µm<extra></extra>`
          : `${target.name || 'Face'}<br>Surface X: %{x:.2f} mm<br>Surface Y: %{y:.2f} mm<br>Elevation Z: %{customdata:.1f} µm<extra></extra>`
      })

      // 2. Excluded abnormalities rendered in muted grey (keeps surface physically continuous)
      if (abnX.length > 0) {
        traces.push({
          type: 'scatter3d',
          mode: 'markers',
          name: 'Abnormalities (Excluded)',
          showlegend: false,
          x: abnX,
          y: abnY,
          z: abnZ,
          customdata: abnZUm,
          marker: {
            size: pointCloudMarkerSize,
            color: isDark ? '#64748b' : '#94a3b8',
            opacity: 0.45
          },
          hovertemplate: 'Abnormality (Excluded from S<sub>vr</sub>)<br>Surface X: %{x:.2f} mm<br>Surface Y: %{y:.2f} mm<br>Elevation Z: %{customdata:.1f} µm<extra></extra>'
        })
      }
    } else if (currentAbnormalityMode === 'only') {
      // 1. Ghost clean surface in faint grey context silhouette
      if (cleanX.length > 0) {
        traces.push({
          type: 'scatter3d',
          mode: 'markers',
          name: 'Surface (Context)',
          showlegend: false,
          x: cleanX,
          y: cleanY,
          z: cleanZ,
          marker: {
            size: pointCloudMarkerSize,
            color: isDark ? '#334155' : '#cbd5e1',
            opacity: 0.25
          },
          hoverinfo: 'skip'
        })
      }

      // 2. Pop abnormalities in vibrant heatmap color
      traces.push({
        type: 'scatter3d',
        mode: 'markers',
        name: 'Abnormalities',
        showlegend: false,
        x: abnX,
        y: abnY,
        z: abnZ,
        customdata: abnZUm,
        marker: showHeatmap ? {
          size: pointCloudMarkerSize,
          color: abnIntensity,
          colorscale: palette,
          cmin: cmin,
          cmax: cmax,
          cauto: false,
          showscale: false,
          opacity: 1.0
        } : {
          size: pointCloudMarkerSize,
          color: '#f59e0b',
          showscale: false,
          opacity: 1.0
        },
        hovertemplate: (abnX.length === 0)
          ? 'No abnormalities detected in this surface<extra></extra>'
          : (showHeatmap
            ? `Abnormality<br>Surface X: %{x:.2f} mm<br>Surface Y: %{y:.2f} mm<br>Elevation Z: %{customdata:.1f} µm<br>Local Svr: %{marker.color:.1f} µm<extra></extra>`
            : `Abnormality<br>Surface X: %{x:.2f} mm<br>Surface Y: %{y:.2f} mm<br>Elevation Z: %{customdata:.1f} µm<extra></extra>`)
      })
    }
  }

  // Edge / peeled unassigned points
  if (showUnassigned && invalidX && invalidX.length > 0 && currentAbnormalityMode !== 'only') {
    traces.push({
      type: 'scatter3d',
      mode: 'markers',
      name: 'Unprocessed / Edge Points',
      showlegend: false,
      x: invalidX,
      y: invalidY,
      z: invalidZ,
      marker: {
        size: pointCloudMarkerSize,
        color: isDark ? '#64748b' : '#94a3b8',
        opacity: 0.4
      },
      hoverinfo: 'none'
    })
  }

  Plotly.react('chart-container', traces, layout, config).then(() => {
    Plotly.Plots.resize('chart-container')
    updateAllViewColorbar()
    if (!surfaceCameraMap.has(currentFaceKey)) {
      Plotly.relayout('chart-container', {
        'scene.camera': cameraToUse,
        'scene.aspectratio': defaultAspectratio
      })
    }
    const overlay = document.getElementById('chart-loading-overlay')
    if (overlay) overlay.style.display = 'none'

    const container = document.getElementById('chart-container')
    if (container && !container._hasRelayoutCamListener) {
      container._hasRelayoutCamListener = true
      container.on('plotly_relayout', eventData => {
        if (eventData && eventData['scene.camera'] && lastRenderedFaceKey) {
          const c = eventData['scene.camera']
          if (c && c.eye) {
            surfaceCameraMap.set(lastRenderedFaceKey, {
              eye: { ...c.eye },
              up: c.up ? { ...c.up } : { x: 0.0, y: 1.0, z: 0.0 },
              center: c.center ? { ...c.center } : { x: 0, y: 0, z: 0 },
              projection: c.projection ? { ...c.projection } : { type: 'orthographic' }
            })
          }
        }
      })
    }
  }).catch(err => {
    console.error('Plotly render error in render3DSurface:', err)
    const overlay = document.getElementById('chart-loading-overlay')
    if (overlay) overlay.style.display = 'none'
  })
}

function initPointCloudViewer () {
  const canvas = document.getElementById('pointcloud-canvas')
  if (canvas && window.PointCloudViewer && !pointCloudViewer) {
    pointCloudViewer = new window.PointCloudViewer(canvas, {
      onFaceClick: faceIdx => {
        if (currentResult && currentResult.patches && currentResult.patches[faceIdx]) {
          if (activePatchIndex === faceIdx) {
            selectOverview({ resetCamera: true })
          } else {
            selectFace(faceIdx)
          }
        }
      }
    })
  }
}

function render3DObject (res) {
  if (!res) return
  initPointCloudViewer()
  if (!pointCloudViewer) return

  if (lastLoadedResult !== res) {
    pointCloudViewer.setData(res)
    lastLoadedResult = res
  }
  pointCloudViewer.setActivePatch(activePatchIndex)
  pointCloudViewer.setPointSize(pointCloudMarkerSize)
  pointCloudViewer.setShowUnassigned(showUnassignedCheckbox ? showUnassignedCheckbox.checked : true)
  if (pointCloudViewer.setShowHeatmap) {
    pointCloudViewer.setShowHeatmap(showHeatmapCheckbox ? showHeatmapCheckbox.checked : true)
  }
  if (pointCloudViewer.setAutofitLegend) {
    pointCloudViewer.setAutofitLegend(autofitLegendCheckbox ? autofitLegendCheckbox.checked : false)
  }
  pointCloudViewer.setTheme(getTheme() === 'dark')
  if (pointCloudViewer.setPalette && paletteSelect) {
    pointCloudViewer.setPalette(paletteSelect.value)
  }
  pointCloudViewer.render()
  updateAllViewColorbar()
}

function updateAllViewColorbar () {
  const colorbarEl = document.getElementById('all-view-colorbar')
  if (!colorbarEl) return

  // Display when heatmap is active and a result is loaded
  const showHeatmap = showHeatmapCheckbox ? showHeatmapCheckbox.checked : true
  if (!showHeatmap || !currentResult) {
    colorbarEl.style.display = 'none'
    return
  }

  colorbarEl.style.display = 'flex'
  colorbarEl.style.flexDirection = 'column'

  const unit = (unitSelect && unitSelect.value) ? unitSelect.value : 'µm'
  const unitLabel = unit === 'µm' ? '&micro;m' : unit
  const titleEl = document.getElementById('all-colorbar-title')
  if (titleEl) {
    titleEl.innerHTML = `S<sub>vr</sub> (${unitLabel})`
  }

  // Update colormap gradient strip according to palette selection
  const stripEl = document.getElementById('all-colorbar-strip')
  const palette = paletteSelect ? paletteSelect.value : 'Jet'
  if (stripEl) {
    stripEl.className = 'colorbar-strip ' + palette.toLowerCase()
  }

  const autofit = autofitLegendCheckbox ? autofitLegendCheckbox.checked : false
  let minVal = 0.0
  let maxVal = 500.0

  if (autofit && currentViewMode === '3d-surface') {
    // Face Topography View
    const target = (currentResult.is_3d && activePatchIndex >= 0 && currentResult.patches && currentResult.patches[activePatchIndex])
      ? currentResult.patches[activePatchIndex]
      : currentResult

    if (target && target._extractedSurface) {
      minVal = target._extractedSurface.cmin
      maxVal = target._extractedSurface.cmax
    } else {
      const targetSvr = (target && typeof target.svr_um === 'number') ? target.svr_um : 50.0
      minVal = targetSvr * 0.5
      maxVal = targetSvr * 1.5
    }
  } else if (autofit) {
    // Whole 3D Object / Part View
    let svrMin = 0.0
    let svrMax = 100.0
    if (pointCloudViewer && typeof pointCloudViewer.getSvrRange === 'function') {
      const range = pointCloudViewer.getSvrRange()
      if (range && isFinite(range.min) && isFinite(range.max)) {
        svrMin = range.min
        svrMax = range.max
      }
    } else if (currentResult) {
      if (typeof currentResult.best_svr_um === 'number' && typeof currentResult.worst_svr_um === 'number' && currentResult.worst_svr_um > currentResult.best_svr_um) {
        svrMin = currentResult.best_svr_um
        svrMax = currentResult.worst_svr_um
      } else if (typeof currentResult.min_svr_um === 'number' && typeof currentResult.max_svr_um === 'number') {
        svrMin = currentResult.min_svr_um
        svrMax = currentResult.max_svr_um
      } else if (typeof currentResult.svr_um === 'number') {
        svrMin = currentResult.svr_um * 0.5
        svrMax = currentResult.svr_um * 1.5
      }
    }
    minVal = svrMin
    maxVal = svrMax
  }

  if (maxVal <= minVal) {
    maxVal = minVal + 1.0
  }

  const span = maxVal - minVal

  const formatTick = valUm => {
    if (!isFinite(valUm)) return '-'
    if (unit === 'mm') {
      const v = valUm / 1000.0
      const spanMm = span / 1000.0
      return v.toFixed(spanMm < 0.05 ? 4 : 3)
    }
    if (unit === 'in') {
      const v = valUm / 25400.0
      const spanIn = span / 25400.0
      return v.toFixed(spanIn < 0.002 ? 5 : 4)
    }
    return valUm.toFixed(1)
  }

  const t4 = document.getElementById('all-tick-4')
  const t3 = document.getElementById('all-tick-3')
  const t2 = document.getElementById('all-tick-2')
  const t1 = document.getElementById('all-tick-1')
  const t0 = document.getElementById('all-tick-0')

  if (t4) t4.textContent = formatTick(maxVal)
  if (t3) t3.textContent = formatTick(minVal + span * 0.75)
  if (t2) t2.textContent = formatTick(minVal + span * 0.50)
  if (t1) t1.textContent = formatTick(minVal + span * 0.25)
  if (t0) t0.textContent = formatTick(minVal)
}

if (showHeatmapCheckbox) {
  showHeatmapCheckbox.addEventListener('change', () => {
    const show = showHeatmapCheckbox.checked
    const robustWrap = document.getElementById('robust-contrast-wrap')
    if (robustWrap) {
      robustWrap.style.display = show ? 'flex' : 'none'
    }
    if (pointCloudViewer && pointCloudViewer.setShowHeatmap) {
      pointCloudViewer.setShowHeatmap(show)
    }
    if (currentResult && currentViewMode !== '3d-object') {
      updateActiveChart()
    }
    updateAllViewColorbar()
  })
}

if (showUnassignedCheckbox) {
  showUnassignedCheckbox.addEventListener('change', () => {
    const show = showUnassignedCheckbox.checked
    if (pointCloudViewer) {
      pointCloudViewer.setShowUnassigned(show)
    }
    if (currentResult && currentViewMode !== '3d-object') {
      updateActiveChart()
    }
    renderShapeMiniPreview()
  })
}


function exportScientificHeatmap (target, baseName) {
  if (!target || !window.Plotly) return
  ensureGrid2D(target)

  const rawGrid = (target.grid_svr && Array.isArray(target.grid_svr) && target.grid_svr.length > 0)
    ? target.grid_svr
    : (target.grid_z && Array.isArray(target.grid_z) ? target.grid_z : null)

  if (!rawGrid || rawGrid.length === 0 || !rawGrid[0] || rawGrid[0].length === 0) {
    const chartElem = document.getElementById('chart-container')
    if (chartElem) {
      Plotly.toImage(chartElem, { format: 'png', width: 2000, height: 1500, scale: 2 })
        .then(url => downloadDataUri(url, `${baseName}_topography.png`))
    }
    return
  }

  const unit = unitSelect ? unitSelect.value : 'µm'
  const robust = robustCheckbox ? robustCheckbox.checked : false
  const palette = paletteSelect ? paletteSelect.value : 'Viridis'

  const numRows = rawGrid.length
  const numCols = rawGrid[0].length
  const pitch = typeof target.pitch_mm === 'number'
    ? target.pitch_mm
    : (typeof target.grid_z_pitch_mm === 'number' ? target.grid_z_pitch_mm : 0.2)

  const abnMask = target.grid_abnormal_mask
  const isFiltered = (currentAbnormalityMode === 'filtered' || currentAbnormalityMode === 'without')
  const isOnlyAbn = (currentAbnormalityMode === 'only')

  let unitDivisor = 1.0
  if (unit === 'mm') unitDivisor = 1000.0
  else if (unit === 'in') unitDivisor = 25400.0

  const flatValues = []
  const zData = new Array(numRows)

  for (let r = 0; r < numRows; r++) {
    const rowSrc = rawGrid[r]
    const rowDst = new Array(numCols)
    for (let c = 0; c < numCols; c++) {
      const val = rowSrc ? rowSrc[c] : null
      if (typeof val === 'number' && !isNaN(val)) {
        const isAbn = Boolean(abnMask && abnMask[r] && abnMask[r][c])
        if (isFiltered && isAbn) {
          rowDst[c] = null
        } else if (isOnlyAbn && !isAbn) {
          rowDst[c] = null
        } else {
          const converted = val / unitDivisor
          rowDst[c] = converted
          flatValues.push(converted)
        }
      } else {
        rowDst[c] = null
      }
    }
    zData[r] = rowDst
  }

  flatValues.sort((a, b) => a - b)
  let cmin = flatValues.length > 0 ? flatValues[0] : 0
  let cmax = flatValues.length > 0 ? flatValues[flatValues.length - 1] : 1
  if (robust && flatValues.length > 20) {
    cmin = flatValues[Math.floor(flatValues.length * 0.02)]
    cmax = flatValues[Math.floor(flatValues.length * 0.98)]
  }
  if (cmax <= cmin) cmax = cmin + 1.0

  const spanX = Math.max(0.1, (numCols - 1) * pitch)
  const spanY = Math.max(0.1, (numRows - 1) * pitch)

  let finalZ = zData
  let finalCols = numCols
  let finalRows = numRows

  // If rectangular sample is taller than wide, rotate 90° clockwise to orient width-ways (landscape)
  if (spanY > spanX) {
    finalCols = numRows
    finalRows = numCols
    finalZ = new Array(finalRows)
    for (let r = 0; r < finalRows; r++) {
      const newRow = new Array(finalCols)
      for (let c = 0; c < finalCols; c++) {
        newRow[c] = zData[c][numCols - 1 - r]
      }
      finalZ[r] = newRow
    }
  }

  const xCoords = new Array(finalCols)
  for (let c = 0; c < finalCols; c++) xCoords[c] = +(c * pitch).toFixed(3)
  const yCoords = new Array(finalRows)
  for (let r = 0; r < finalRows; r++) yCoords[r] = +(r * pitch).toFixed(3)

  const patchName = target.name || (activePatchIndex >= 0 ? `Face ${activePatchIndex + 1}` : '')
  const titleText = patchName ? `${baseName} — ${patchName}` : baseName

  const meta = []
  const svrVal = (isFiltered && typeof target.svr_clean_um === 'number')
    ? target.svr_clean_um
    : target.svr_um
  if (typeof svrVal === 'number') meta.push(`S<sub>vr</sub> = ${(svrVal / unitDivisor).toFixed(1)} ${unit}`)
  if (typeof target.sa_um === 'number') meta.push(`S<sub>a</sub> = ${(target.sa_um / unitDivisor).toFixed(1)} ${unit}`)
  if (typeof target.sq_um === 'number') meta.push(`S<sub>q</sub> = ${(target.sq_um / unitDivisor).toFixed(1)} ${unit}`)
  meta.push(`Pitch = ${pitch.toFixed(2)} mm`)
  if (isFiltered) meta.push('Filtered')
  else if (isOnlyAbn) meta.push('Abnormalities Only')

  const trace = {
    type: 'heatmap',
    z: finalZ,
    x: xCoords,
    y: yCoords,
    colorscale: palette,
    zmin: cmin,
    zmax: cmax,
    zsmooth: false,
    showscale: true,
    colorbar: {
      title: {
        text: `<b>S<sub>vr</sub> (${unit})</b>`,
        side: 'top',
        font: {
          family: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
          size: 14,
          color: '#111827'
        }
      },
      len: 0.92,
      thickness: 24,
      outlinewidth: 1.5,
      outlinecolor: '#111827',
      tickfont: {
        family: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
        size: 12,
        color: '#111827'
      },
      tickcolor: '#111827',
      ticklen: 5,
      tickwidth: 1.5,
      x: 1.02,
      xpad: 14
    }
  }

  const finalSpanX = Math.max(0.1, (finalCols - 1) * pitch)
  const finalSpanY = Math.max(0.1, (finalRows - 1) * pitch)
  const dataAspect = finalSpanX / finalSpanY

  let figWidth = 1200
  let figHeight = 900
  if (dataAspect > 1.8) {
    figWidth = 1400
    figHeight = Math.max(650, Math.min(950, Math.round(1400 / (dataAspect * 0.85))))
  } else {
    figWidth = 1200
    figHeight = Math.max(750, Math.min(960, Math.round(1200 / dataAspect)))
  }

  const layout = {
    width: figWidth,
    height: figHeight,
    paper_bgcolor: '#ffffff',
    plot_bgcolor: '#f8fafc',
    margin: { l: 90, r: 120, t: 85, b: 80 },
    title: {
      text: `<b>${titleText}</b><br><span style="font-size: 13px; color: #4b5563; font-weight: normal;">${meta.join('   |   ')}</span>`,
      x: 0.05,
      xanchor: 'left',
      y: 0.96,
      yanchor: 'top',
      font: {
        family: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
        size: 18,
        color: '#111827'
      }
    },
    xaxis: {
      title: {
        text: '<b>X (mm)</b>',
        standoff: 14,
        font: {
          family: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
          size: 15,
          color: '#111827'
        }
      },
      showgrid: false,
      zeroline: false,
      showline: true,
      linewidth: 1.5,
      linecolor: '#111827',
      mirror: true,
      ticks: 'outside',
      ticklen: 6,
      tickwidth: 1.5,
      tickcolor: '#111827',
      tickfont: {
        family: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
        size: 13,
        color: '#111827'
      }
    },
    yaxis: {
      title: {
        text: '<b>Y (mm)</b>',
        standoff: 14,
        font: {
          family: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
          size: 15,
          color: '#111827'
        }
      },
      scaleanchor: 'x',
      scaleratio: 1,
      showgrid: false,
      zeroline: false,
      showline: true,
      linewidth: 1.5,
      linecolor: '#111827',
      mirror: true,
      ticks: 'outside',
      ticklen: 6,
      tickwidth: 1.5,
      tickcolor: '#111827',
      tickfont: {
        family: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
        size: 13,
        color: '#111827'
      }
    }
  }

  const offscreen = document.createElement('div')
  offscreen.style.position = 'fixed'
  offscreen.style.left = '-9999px'
  offscreen.style.top = '-9999px'
  offscreen.style.width = `${figWidth}px`
  offscreen.style.height = `${figHeight}px`
  document.body.appendChild(offscreen)

  return Plotly.newPlot(offscreen, [trace], layout, { staticPlot: true, responsive: false })
    .then(() => {
      return Plotly.toImage(offscreen, {
        format: 'png',
        width: figWidth,
        height: figHeight,
        scale: 2
      })
    })
    .then(dataUrl => {
      const patchSlug = patchName ? `_${patchName.toLowerCase().replace(/[^a-z0-9]+/g, '_')}` : ''
      downloadDataUri(dataUrl, `${baseName}${patchSlug}_heatmap.png`)
    })
    .catch(err => {
      console.error('Failed to export scientific heatmap figure:', err)
    })
    .finally(() => {
      try {
        Plotly.purge(offscreen)
      } catch (e) {}
      if (offscreen.parentNode) {
        offscreen.parentNode.removeChild(offscreen)
      }
    })
}

function renderVariogram (target) {
  const isDark = getTheme() === 'dark'
  const chartBg = isDark ? '#1a1d25' : '#ffffff'
  const chartText = isDark ? '#9ca3af' : '#515154'
  const chartGrid = isDark ? 'rgba(255, 255, 255, 0.07)' : 'rgba(0, 0, 0, 0.06)'
  const tickColor = isDark ? '#6b7280' : '#86868b'
  const unit = unitSelect ? unitSelect.value : 'µm'
  const varSectionTitle = document.getElementById('var-section-title')
  const varChartElem = document.getElementById('variogram-chart')
  const varCard = document.getElementById('variogram-card')

  // The variogram is turned off for Part Overview mode (hiding container and border)
  if (!currentResult || (currentResult.is_3d && activePatchIndex === -1)) {
    if (varCard) varCard.style.display = 'none'
    if (varSectionTitle) varSectionTitle.style.display = 'none'
    if (varChartElem) varChartElem.style.display = 'none'
    return
  }

  if (varCard) varCard.style.display = 'block'
  if (varSectionTitle) varSectionTitle.style.display = 'block'
  if (varChartElem) varChartElem.style.display = 'block'

  // Determine active single data source for variogram
  let activePatch = target
  let patchColor = isDark ? '#d93848' : '#a6192e'
  if (target && target.name && currentResult?.is_3d) {
    const faceIdx = activePatchIndex >= 0 ? activePatchIndex : 0
    patchColor = FACE_PALETTE[faceIdx % FACE_PALETTE.length]
  }

  if (varSectionTitle) {
    varSectionTitle.innerHTML = 'Autocorrelation Variogram &gamma;(h)'
  }

  const bins = activePatch ? (activePatch.var_bins || activePatch.variogram_bins || []) : []
  if (!bins || bins.length === 0) {
    console.warn('renderVariogram: No var_bins data provided', activePatch)
    return
  }

  const distances = bins.map((_, i) => i * 0.5 + 0.25)
  const binVals = bins.map(v => {
    if (unit === 'mm') return v / 1000.0
    if (unit === 'in') return v / 25400.0
    return v
  })

  const trace = {
    x: distances,
    y: binVals,
    name: activePatch.name || 'Variogram',
    mode: 'lines+markers',
    marker: { size: 4, color: patchColor },
    line: { width: 1.8, color: patchColor },
    hovertemplate: `d: %{x:.2f} mm<br>v(d): %{y:.3f} ${unit}<extra></extra>`
  }

  const layout = {
    height: 165,
    margin: { l: 45, r: 12, t: 8, b: 38 },
    showlegend: false,
    xaxis: {
      title: { text: 'Bucket d (mm)', font: { size: 9, color: chartText } },
      range: [0.0, 5.0],
      dtick: 1.0,
      tickvals: [0, 1, 2, 3, 4, 5],
      ticktext: ['0', '1', '2', '3', '4', '5'],
      tickfont: { size: 8, color: chartText },
      showgrid: true,
      gridcolor: chartGrid,
      color: chartText,
      tickcolor: tickColor
    },
    yaxis: {
      title: { text: `v(d) (${unit})`, font: { size: 9, color: chartText } },
      rangemode: 'tozero',
      tickfont: { size: 8, color: chartText },
      showgrid: true,
      gridcolor: chartGrid,
      color: chartText,
      tickcolor: tickColor
    },
    plot_bgcolor: chartBg,
    paper_bgcolor: chartBg,
    font: {
      family: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      color: chartText,
      size: 9
    }
  }

  Plotly.react('variogram-chart', [trace], layout, {
    responsive: true,
    displaylogo: false
  })
}

// Event Listeners
dropzone.addEventListener('click', e => {
  if (isAnalyzing) return
  if (e && e.target && (e.target.closest('.sample-chip') || e.target.closest('#dropzone-browse-btn') || e.target.closest('.hero-samples-section') || e.target.closest('.dropzone-standards-bar'))) {
    return
  }
  fileInput.value = ''
  fileInput.click()
})
dropzone.addEventListener('keydown', e => {
  if (isAnalyzing) return
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    fileInput.value = ''
    fileInput.click()
  }
})
if (dropzoneReplaceBtn) {
  dropzoneReplaceBtn.addEventListener('click', e => {
    e.stopPropagation()
    if (isAnalyzing) return
    fileInput.value = ''
    fileInput.click()
  })
}
fileInput.addEventListener('change', e => {
  if (isAnalyzing) return
  if (e.target.files && e.target.files.length > 0) {
    handleFileSelect(e.target.files[0])
  }
})

// Mini-map static thumbnail click: links back to 3D scan view
const shapeMiniPreviewElem = document.getElementById('shape-mini-preview')
const miniPreviewCanvas = document.getElementById('mini-preview-canvas')

function handleMiniPreviewClick (e) {
  if (e) {
    if (e.preventDefault) e.preventDefault()
    if (e.stopPropagation) e.stopPropagation()
  }
  if (!currentResult) return
  if (!currentResult.is_3d || !currentResult.patches) {
    selectOverview()
    return
  }
  selectOverview({ resetCamera: true })
}

if (shapeMiniPreviewElem) {
  shapeMiniPreviewElem.addEventListener('click', handleMiniPreviewClick)
}
if (miniPreviewCanvas) {
  miniPreviewCanvas.addEventListener('click', handleMiniPreviewClick)
}

dropzone.addEventListener('dragover', e => {
  e.preventDefault()
  dropzone.classList.add('dragover')
})
dropzone.addEventListener('dragleave', () =>
  dropzone.classList.remove('dragover')
)
dropzone.addEventListener('drop', e => {
  e.preventDefault()
  dropzone.classList.remove('dragover')
  if (isAnalyzing) return
  if (e.dataTransfer.files.length > 0) {
    handleFileSelect(e.dataTransfer.files[0])
  }
})

// Unit conversion updates numerical values in-place without resetting camera, face selection, or viewport
function updateUnitDisplay () {
  const unit = unitSelect ? unitSelect.value : 'µm'

  // 1. Update unit tag on Verdict Card
  const unitTag = document.getElementById('verdict-unit-tag')
  if (unitTag) unitTag.textContent = unit

  if (!currentResult) {
    updateAllViewColorbar()
    return
  }

  // 2. Update KPI Card numbers according to current mode without resetting camera or view
  updateKpiVerdictDisplay()
  if (currentResult.is_3d && activePatchIndex >= 0 && currentResult.patches && currentResult.patches[activePatchIndex]) {
    // Face Inspection mode (deep dive into specific face)
    const patch = currentResult.patches[activePatchIndex]
    if (secVal1) secVal1.textContent = formatVal(patch.sa_um, unit)
    if (secVal2) secVal2.textContent = formatVal(patch.sq_um, unit)
    updateAbnormalityCard(patch, unit)
  } else if (currentResult.is_3d) {
    // Whole Part Overview mode
    const worstPatch = getWorstPatch(currentResult)
    if (secVal1) secVal1.textContent = worstPatch ? formatVal(worstPatch.sa_um, unit) : '-'
    if (secVal2) secVal2.textContent = worstPatch ? formatVal(worstPatch.sq_um, unit) : '-'
    if (secVal3) secVal3.textContent = formatVal(currentResult.worst_svr_um || (worstPatch ? worstPatch.svr_um : 0), unit)
    if (secVal4) secVal4.textContent = formatVal(currentResult.area_weighted_svr_um || currentResult.mean_svr_um || 0, unit)
    updateAbnormalityCard(getOverviewAbnormalityData(currentResult), unit)
  } else {
    // Single Surface mode
    if (secVal1) secVal1.textContent = formatVal(currentResult.sa_um, unit)
    if (secVal2) secVal2.textContent = formatVal(currentResult.sq_um, unit)
    updateAbnormalityCard(currentResult, unit)
  }

  // 3. Update Svr in the Faces Table (if present) without re-rendering rows
  if (facesTbody && currentResult.is_3d && currentResult.patches) {
    currentResult.patches.forEach((patch, idx) => {
      const row = facesTbody.querySelector(`tr[data-patch-idx="${idx}"]`)
      if (row && row.cells && row.cells[3]) {
        row.cells[3].innerHTML = `<strong>${formatVal(patch.svr_um, unit)}</strong>`
      }
    })
  }

  // 4. Update Colorbar Legend Overlay
  updateAllViewColorbar()

  // 5. If in 3D topography mode, update hovertemplate on Plotly without touching camera
  if (currentViewMode === '3d-surface') {
    const chartContainer = document.getElementById('chart-container')
    if (chartContainer && chartContainer.data && chartContainer.data.length > 0) {
      const showHeatmap = showHeatmapCheckbox ? showHeatmapCheckbox.checked : true
      const target = (currentResult.is_3d && activePatchIndex >= 0 && currentResult.patches && currentResult.patches[activePatchIndex])
        ? currentResult.patches[activePatchIndex]
        : currentResult
      const hover = showHeatmap
        ? `Surface X: %{x:.2f} mm<br>Surface Y: %{y:.2f} mm<br>Elevation Z: %{customdata:.1f} µm<br>Local Svr: %{marker.color:.1f} µm<extra></extra>`
        : `${target.name || 'Face'}<br>Surface X: %{x:.2f} mm<br>Surface Y: %{y:.2f} mm<br>Elevation Z: %{customdata:.1f} µm<extra></extra>`
      try {
        Plotly.restyle(chartContainer, { hovertemplate: [hover] }, [0])
      } catch (err) {}
    }
  }
}

// Unit switch updates numbers in-place without resetting camera or view
unitSelect.addEventListener('change', () => {
  updateUnitDisplay()
})
paletteSelect.addEventListener('change', () => {
  if (pointCloudViewer && pointCloudViewer.setPalette) {
    pointCloudViewer.setPalette(paletteSelect.value)
  }
  if (currentResult) {
    updateActiveChart()
  }
  updateAllViewColorbar()
})
robustCheckbox.addEventListener('change', () => {
  if (currentResult) {
    updateActiveChart()
  }
})

// Point size slider (.25 - .5 - 1.0)
const POINT_SIZES = [0.25, 0.5, 1.0]
let currentDiscreteIdx = 1
let plotlyRestyleInProgress = false
let pendingPlotlySize = null

function updatePlotlyPointSize (sz) {
  pendingPlotlySize = sz
  if (plotlyRestyleInProgress) return
  plotlyRestyleInProgress = true

  requestAnimationFrame(() => {
    const targetSz = pendingPlotlySize
    pendingPlotlySize = null
    const chartContainerElem = document.getElementById('chart-container')
    if (chartContainerElem && chartContainerElem.data && chartContainerElem.data.length > 0) {
      const traceIndices = chartContainerElem.data.length > 1 ? [0, 1] : [0]
      Plotly.restyle('chart-container', { 'marker.size': targetSz }, traceIndices)
        .catch(() => {})
        .finally(() => {
          plotlyRestyleInProgress = false
          if (pendingPlotlySize !== null && pendingPlotlySize !== targetSz) {
            updatePlotlyPointSize(pendingPlotlySize)
          }
        })
    } else {
      plotlyRestyleInProgress = false
    }
  })
}

function setDiscretePointSize (idx, force = false) {
  const clampedIdx = Math.max(0, Math.min(2, idx))
  if (!force && clampedIdx === currentDiscreteIdx && pointSizeSlider && parseInt(pointSizeSlider.value, 10) === clampedIdx) {
    return
  }
  currentDiscreteIdx = clampedIdx

  if (pointSizeSlider && parseInt(pointSizeSlider.value, 10) !== clampedIdx) {
    pointSizeSlider.value = clampedIdx
  }
  const sz = POINT_SIZES[clampedIdx] !== undefined ? POINT_SIZES[clampedIdx] : 0.5
  pointCloudMarkerSize = sz
  if (pointSizeVal) {
    pointSizeVal.textContent = sz
  }
  document.querySelectorAll('#point-size-stops .point-size-stop').forEach(s => {
    s.classList.toggle('active', s.getAttribute('data-idx') === String(clampedIdx))
  })

  // 1. Instant synchronous render on WebGL PointCloudViewer (All view / Cube)
  if (pointCloudViewer) {
    pointCloudViewer.setPointSize(sz)
  }

  // 2. Non-blocking, frame-throttled update on Plotly 3D Topography
  if (currentViewMode === '3d-surface') {
    updatePlotlyPointSize(sz)
  }
}

if (pointSizeSlider) {
  pointSizeSlider.addEventListener('input', () => {
    const idx = parseInt(pointSizeSlider.value, 10)
    setDiscretePointSize(idx)
  })
}

// Click anywhere on wrapper or track to jump directly to stop
const pointSizeWrapper = document.querySelector('.point-size-slider-wrapper')
if (pointSizeWrapper) {
  pointSizeWrapper.addEventListener('click', e => {
    if (e.target === pointSizeSlider) return
    const rect = pointSizeWrapper.getBoundingClientRect()
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    const idx = Math.round(ratio * 2)
    setDiscretePointSize(idx)
  })
}

// Click or press Enter/Space directly on .25, .5, 1.0 text labels
document.querySelectorAll('#point-size-stops .point-size-stop').forEach(stopEl => {
  stopEl.addEventListener('click', e => {
    e.preventDefault()
    e.stopPropagation()
    const idx = parseInt(stopEl.getAttribute('data-idx'), 10)
    setDiscretePointSize(idx)
  })
  stopEl.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      e.stopPropagation()
      const idx = parseInt(stopEl.getAttribute('data-idx'), 10)
      setDiscretePointSize(idx)
    }
  })
})

// Z-Scale elevation exaggeration controls (1x, 10x, 25x, 50x)
document.querySelectorAll('#z-scale-stops .z-scale-stop').forEach(btn => {
  btn.addEventListener('click', e => {
    e.preventDefault()
    e.stopPropagation()
    document.querySelectorAll('#z-scale-stops .z-scale-stop').forEach(b => b.classList.remove('active'))
    btn.classList.add('active')
    currentZExaggeration = parseFloat(btn.getAttribute('data-zscale')) || 1.0
    if (currentResult && currentViewMode !== '3d-object') {
      if (currentResult.patches) currentResult.patches.forEach(p => { p._extractedSurface = null })
      currentResult._extractedSurface = null
      updateActiveChart()
    }
  })
  btn.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      btn.click()
    }
  })
})

// Abnormality View HUD segmented control [ All | Without | Abnormalities ]
document.querySelectorAll('#abn-view-stops .abn-view-stop').forEach(btn => {
  btn.addEventListener('click', e => {
    e.preventDefault()
    e.stopPropagation()
    const mode = btn.getAttribute('data-mode') || 'all'
    setAbnormalityMode(mode)
  })
  btn.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      btn.click()
    }
  })
})

// Physical filter settings re-run analysis
;[gridPitchInput, shortCutoffInput, longCutoffInput, gaussianCheckbox].forEach(
  el => {
    el.addEventListener('change', () => {
      if (selectedFile) startAnalysis(selectedFile)
    })
  }
)

// Tab Switching & Data Drawer Toggle
document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', e => {
    e.stopPropagation()
    const tabId = btn.dataset.tab
    const isAlreadyActive = btn.classList.contains('active')
    const dock = document.getElementById('bottom-dock')
    const isExpanded = dock ? dock.classList.contains('expanded') : false

    if (isAlreadyActive && isExpanded) {
      // Clicked active tab while expanded -> collapse!
      if (dock) dock.classList.remove('expanded')
    } else {
      // Switch tab and expand
      document
        .querySelectorAll('.tab-btn')
        .forEach(b => b.classList.remove('active'))
      document
        .querySelectorAll('.tab-content')
        .forEach(c => c.classList.remove('active'))
      btn.classList.add('active')
      const targetContent = document.getElementById(tabId)
      if (targetContent) targetContent.classList.add('active')
      if (dock) dock.classList.add('expanded')
    }
    window.dispatchEvent(new Event('resize'))
  })
})

// Download Report
downloadBtn.addEventListener('click', () => {
  if (!currentResult) return
  const blob = new Blob([currentResult.report_text], { type: 'text/plain' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  const name = (currentResult.effective_name || 'inspection').split('.')[0]
  a.download = `roughness_report_${name}.txt`
  a.click()
  URL.revokeObjectURL(url)
})

// Reference Standards Loader
async function loadSampleScan (fileName) {
  if (isAnalyzing) return
  try {
    isAnalyzing = true
    setProcessingUploadVisibility(true, fileName)

    const benchmarksPopover = document.getElementById('benchmarks-popover')
    if (benchmarksPopover) benchmarksPopover.style.display = 'none'
    const benchmarksBtn = document.getElementById('benchmarks-btn')
    if (benchmarksBtn) benchmarksBtn.classList.remove('active')

    document.querySelectorAll('.sample-btn, .sample-chip').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-sample') === fileName)
    })

    if (completeTimeout) {
      clearTimeout(completeTimeout)
      completeTimeout = null
    }
    currentPercent = 10
    targetPercent = 25
    if (progressBar) progressBar.style.display = 'block'
    if (progressFill) progressFill.style.width = '10%'
    setProgress(20, `Fetching reference standard ${fileName}...`)
    if (statusDot) statusDot.className = 'status-dot analyzing'

    if (resultsContainer && resultsContainer.style.display !== 'none') {
      resultsContainer.style.opacity = '0.45'
      resultsContainer.style.pointerEvents = 'none'
    }

    const response = await fetch(`samples/${fileName}`)
    if (!response.ok) {
      throw new Error(`Failed to load ${fileName} (HTTP ${response.status})`)
    }

    setProgress(35, `Reading ${fileName}...`)
    const blob = await response.blob()
    const file = new File([blob], fileName, { type: 'application/octet-stream' })
    file.isSampleScan = true

    // Note: handleFileSelect will startAnalysis
    isAnalyzing = false
    handleFileSelect(file)
  } catch (err) {
    isAnalyzing = false
    setProcessingUploadVisibility(false)
    const sampleSelect = document.getElementById('sample-select')
    if (sampleSelect) {
      sampleSelect.selectedIndex = 0
      sampleSelect.value = ''
    }
    resetProgress()
    if (statusDot) statusDot.className = 'status-dot ready'
    if (statusText) statusText.textContent = `Error: ${err.message}`
    console.error('Error loading sample:', err)
  }
}

// Attach listeners to any trigger buttons with data-sample attribute
document.querySelectorAll('[data-sample]').forEach(btn => {
  btn.addEventListener('click', e => {
    e.preventDefault()
    e.stopPropagation()
    if (isAnalyzing) return
    const sample = btn.getAttribute('data-sample')
    if (sample) loadSampleScan(sample)
  })
})

// Initialize on page load
initTheme()
initWorker()
if (unitSelect) {
  unitSelect.value = 'µm'
}

window.addEventListener('resize', () => {
  const chartContainer = document.getElementById('chart-container')
  if (chartContainer && (currentViewMode === '2d' || currentViewMode === '3d-surface')) {
    Plotly.Plots.resize(chartContainer)
  }
  const varChart = document.getElementById('variogram-chart')
  if (varChart) {
    Plotly.Plots.resize(varChart)
  }
})

// Continuously keep chart container filled vertically to match KPI card
if (window.ResizeObserver) {
  const kpiEl = document.getElementById('kpi-card')
  const chartCont = document.getElementById('chart-container')
  if (kpiEl && chartCont) {
    let resizeTimer = null
    const ro = new ResizeObserver(() => {
      if (currentViewMode !== '3d-object' && chartCont.style.display !== 'none') {
        const kpiH = kpiEl.offsetHeight
        if (kpiH > 200) {
          const targetH = Math.max(580, kpiH - 16)
          if (Math.abs(chartCont.offsetHeight - targetH) > 6) {
            chartCont.style.height = `${targetH}px`
            clearTimeout(resizeTimer)
            resizeTimer = setTimeout(() => {
              if (window.Plotly && chartCont.data) {
                Plotly.relayout(chartCont, { height: targetH })
              }
            }, 30)
          }
        }
      }
    })
    ro.observe(kpiEl)
  }
}

// Workbench UI Controls & Interaction Wire-up
const openScanBtn = document.getElementById('open-scan-btn')
if (openScanBtn && fileInput) {
  openScanBtn.addEventListener('click', () => {
    if (isAnalyzing) return
    fileInput.click()
  })
}

const dropzoneBrowseBtn = document.getElementById('dropzone-browse-btn')
if (dropzoneBrowseBtn && fileInput) {
  dropzoneBrowseBtn.addEventListener('click', e => {
    e.stopPropagation()
    if (isAnalyzing) return
    fileInput.click()
  })
}

// Settings, Benchmarks & Export Popovers
const settingsToggleBtn = document.getElementById('settings-toggle-btn')
const settingsPopover = document.getElementById('settings-popover')
const settingsCloseBtn = document.getElementById('settings-close-btn')
const benchmarksBtn = document.getElementById('benchmarks-btn')
const benchmarksPopover = document.getElementById('benchmarks-popover')
const benchmarksCloseBtn = document.getElementById('benchmarks-close-btn')
const exportBtn = document.getElementById('export-btn')
const exportPopover = document.getElementById('export-popover')
const exportCloseBtn = document.getElementById('export-close-btn')

function closeAllPopovers () {
  if (settingsPopover) settingsPopover.style.display = 'none'
  if (settingsToggleBtn) settingsToggleBtn.classList.remove('active')
  if (benchmarksPopover) benchmarksPopover.style.display = 'none'
  if (benchmarksBtn) benchmarksBtn.classList.remove('active')
  if (exportPopover) exportPopover.style.display = 'none'
  if (exportBtn) exportBtn.classList.remove('active')
}

if (settingsToggleBtn && settingsPopover) {
  settingsToggleBtn.addEventListener('click', e => {
    e.stopPropagation()
    const isOpen = settingsPopover.style.display !== 'none'
    closeAllPopovers()
    if (!isOpen) {
      updateSettingsResetBtn()
      settingsPopover.style.display = 'block'
      settingsToggleBtn.classList.add('active')
    }
  })
}

if (settingsCloseBtn && settingsPopover) {
  settingsCloseBtn.addEventListener('click', () => {
    settingsPopover.style.display = 'none'
    if (settingsToggleBtn) settingsToggleBtn.classList.remove('active')
  })
}

// Settings Reset to Default (only available when settings aren't default)
const SETTINGS_DEFAULTS = {
  unit: 'µm',
  palette: 'Jet',
  gridPitch: 0.20,
  shortCutoff: 1.0,
  longCutoff: 25.0,
  gaussian: true,
  autofitLegend: false
}

const settingsResetBtn = document.getElementById('settings-reset-btn')

function areSettingsDefault () {
  const unit = unitSelect ? unitSelect.value : 'µm'
  const palette = paletteSelect ? paletteSelect.value : 'Jet'
  const pitch = gridPitchInput ? parseFloat(gridPitchInput.value) : 0.20
  const shortCut = shortCutoffInput ? parseFloat(shortCutoffInput.value) : 1.0
  const longCut = longCutoffInput ? parseFloat(longCutoffInput.value) : 25.0
  const gaussian = gaussianCheckbox ? gaussianCheckbox.checked : true
  const autofit = autofitLegendCheckbox ? autofitLegendCheckbox.checked : false

  return (
    unit === SETTINGS_DEFAULTS.unit &&
    palette === SETTINGS_DEFAULTS.palette &&
    Math.abs(pitch - SETTINGS_DEFAULTS.gridPitch) < 1e-4 &&
    Math.abs(shortCut - SETTINGS_DEFAULTS.shortCutoff) < 1e-4 &&
    Math.abs(longCut - SETTINGS_DEFAULTS.longCutoff) < 1e-4 &&
    gaussian === SETTINGS_DEFAULTS.gaussian &&
    autofit === SETTINGS_DEFAULTS.autofitLegend
  )
}

function updateSettingsResetBtn () {
  if (!settingsResetBtn) return
  const isDefault = areSettingsDefault()
  settingsResetBtn.style.display = isDefault ? 'none' : 'inline-flex'
}

function resetSettingsToDefault () {
  let metrologyChanged = false
  if (unitSelect && unitSelect.value !== SETTINGS_DEFAULTS.unit) {
    unitSelect.value = SETTINGS_DEFAULTS.unit
    unitSelect.dispatchEvent(new Event('change'))
  }
  if (paletteSelect && paletteSelect.value !== SETTINGS_DEFAULTS.palette) {
    paletteSelect.value = SETTINGS_DEFAULTS.palette
    paletteSelect.dispatchEvent(new Event('change'))
  }
  if (gridPitchInput && Math.abs(parseFloat(gridPitchInput.value) - SETTINGS_DEFAULTS.gridPitch) >= 1e-4) {
    gridPitchInput.value = '0.20'
    metrologyChanged = true
  }
  if (shortCutoffInput && Math.abs(parseFloat(shortCutoffInput.value) - SETTINGS_DEFAULTS.shortCutoff) >= 1e-4) {
    shortCutoffInput.value = '1.0'
    metrologyChanged = true
  }
  if (longCutoffInput && Math.abs(parseFloat(longCutoffInput.value) - SETTINGS_DEFAULTS.longCutoff) >= 1e-4) {
    longCutoffInput.value = '25.0'
    metrologyChanged = true
  }
  if (gaussianCheckbox && gaussianCheckbox.checked !== SETTINGS_DEFAULTS.gaussian) {
    gaussianCheckbox.checked = SETTINGS_DEFAULTS.gaussian
    metrologyChanged = true
  }
  if (autofitLegendCheckbox && autofitLegendCheckbox.checked !== SETTINGS_DEFAULTS.autofitLegend) {
    autofitLegendCheckbox.checked = SETTINGS_DEFAULTS.autofitLegend
    autofitLegendCheckbox.dispatchEvent(new Event('change'))
  }
  updateSettingsResetBtn()
  if (metrologyChanged && selectedFile) {
    startAnalysis(selectedFile)
  }
}

if (autofitLegendCheckbox) {
  autofitLegendCheckbox.addEventListener('change', () => {
    if (pointCloudViewer && pointCloudViewer.setAutofitLegend) {
      pointCloudViewer.setAutofitLegend(autofitLegendCheckbox.checked)
    }
    if (currentResult && currentViewMode !== '3d-object') {
      updateActiveChart()
    }
    updateAllViewColorbar()
  })
}

if (settingsResetBtn) {
  settingsResetBtn.addEventListener('click', e => {
    e.stopPropagation()
    resetSettingsToDefault()
  })
}

;[unitSelect, paletteSelect, gridPitchInput, shortCutoffInput, longCutoffInput, gaussianCheckbox, autofitLegendCheckbox].forEach(el => {
  if (!el) return
  el.addEventListener('change', updateSettingsResetBtn)
  el.addEventListener('input', updateSettingsResetBtn)
})

updateSettingsResetBtn()

if (benchmarksBtn && benchmarksPopover) {
  benchmarksBtn.addEventListener('click', e => {
    e.stopPropagation()
    const isOpen = benchmarksPopover.style.display !== 'none'
    closeAllPopovers()
    if (!isOpen) {
      benchmarksPopover.style.display = 'block'
      benchmarksBtn.classList.add('active')
    }
  })
}

if (benchmarksCloseBtn && benchmarksPopover) {
  benchmarksCloseBtn.addEventListener('click', () => {
    benchmarksPopover.style.display = 'none'
    if (benchmarksBtn) benchmarksBtn.classList.remove('active')
  })
}

if (exportBtn && exportPopover) {
  exportBtn.addEventListener('click', e => {
    e.stopPropagation()
    if (exportBtn.disabled || isAnalyzing) return
    const isOpen = exportPopover.style.display !== 'none'
    closeAllPopovers()
    if (!isOpen) {
      exportPopover.style.display = 'block'
      exportBtn.classList.add('active')
    }
  })
}

if (exportCloseBtn && exportPopover) {
  exportCloseBtn.addEventListener('click', () => {
    exportPopover.style.display = 'none'
    if (exportBtn) exportBtn.classList.remove('active')
  })
}

document.addEventListener('click', e => {
  if (settingsPopover && settingsPopover.style.display !== 'none') {
    if (!settingsPopover.contains(e.target) && e.target !== settingsToggleBtn && !settingsToggleBtn.contains(e.target)) {
      settingsPopover.style.display = 'none'
      if (settingsToggleBtn) settingsToggleBtn.classList.remove('active')
    }
  }
  if (benchmarksPopover && benchmarksPopover.style.display !== 'none') {
    if (!benchmarksPopover.contains(e.target) && e.target !== benchmarksBtn && !benchmarksBtn.contains(e.target)) {
      benchmarksPopover.style.display = 'none'
      if (benchmarksBtn) benchmarksBtn.classList.remove('active')
    }
  }
  if (exportPopover && exportPopover.style.display !== 'none') {
    if (!exportPopover.contains(e.target) && e.target !== exportBtn && !exportBtn.contains(e.target)) {
      exportPopover.style.display = 'none'
      if (exportBtn) exportBtn.classList.remove('active')
    }
  }
})

// Export Action Handlers
function downloadDataUri (dataUri, filename) {
  const a = document.createElement('a')
  a.href = dataUri
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
}

const exportReportAction = document.getElementById('export-report-action')
if (exportReportAction) {
  exportReportAction.addEventListener('click', () => {
    if (!currentResult) return
    if (exportPopover) exportPopover.style.display = 'none'
    if (exportBtn) exportBtn.classList.remove('active')
    const blob = new Blob([currentResult.report_text || ''], { type: 'text/plain;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const baseName = (currentResult.effective_name || selectedFile?.name || 'scan').replace(/\.[^/.]+$/, '')
    downloadDataUri(url, `${baseName}_metrology_report.txt`)
    URL.revokeObjectURL(url)
  })
}

const exportCsvAction = document.getElementById('export-csv-action')
if (exportCsvAction) {
  exportCsvAction.addEventListener('click', () => {
    if (!currentResult) return
    if (exportPopover) exportPopover.style.display = 'none'
    if (exportBtn) exportBtn.classList.remove('active')

    const unit = unitSelect ? unitSelect.value : 'µm'
    const rows = [
      ['Target Surface', 'Width (mm)', 'Height (mm)', 'Surface Area (mm²)', `Svr (${unit})`, `Sa (${unit})`, `Sq (${unit})`, 'SCRATA Equivalent']
    ]

    if (currentResult.patches && currentResult.patches.length > 0) {
      currentResult.patches.forEach((patch, idx) => {
        const name = patch.name || `Face ${idx + 1}`
        const w = patch.dims_mm ? patch.dims_mm[0].toFixed(1) : '-'
        const h = patch.dims_mm ? patch.dims_mm[1].toFixed(1) : '-'
        const area = (patch.area_mm2 || (patch.dims_mm ? patch.dims_mm[0] * patch.dims_mm[1] : 0)).toFixed(1)
        const svr = (unit === 'mm' ? (patch.svr_um / 1000).toFixed(4) : (unit === 'in' ? (patch.svr_um / 25400).toFixed(5) : patch.svr_um.toFixed(2)))
        const sa = (patch.sa_um ? (unit === 'mm' ? (patch.sa_um / 1000).toFixed(4) : (unit === 'in' ? (patch.sa_um / 25400).toFixed(5) : patch.sa_um.toFixed(2))) : '-')
        const sq = (patch.sq_um ? (unit === 'mm' ? (patch.sq_um / 1000).toFixed(4) : (unit === 'in' ? (patch.sq_um / 25400).toFixed(5) : patch.sq_um.toFixed(2))) : '-')
        const scrata = patch.comparators?.['SCRATA (A802)'] || patch.comparators?.['SCRATA'] || '-'
        rows.push([name, w, h, area, svr, sa, sq, scrata])
      })
    } else {
      const name = currentResult.effective_name || 'Primary Surface'
      const area = currentResult.area_mm2 ? currentResult.area_mm2.toFixed(1) : '-'
      const svr = (unit === 'mm' ? (currentResult.svr_um / 1000).toFixed(4) : (unit === 'in' ? (currentResult.svr_um / 25400).toFixed(5) : currentResult.svr_um.toFixed(2)))
      const sa = (currentResult.sa_um ? (unit === 'mm' ? (currentResult.sa_um / 1000).toFixed(4) : (unit === 'in' ? (currentResult.sa_um / 25400).toFixed(5) : currentResult.sa_um.toFixed(2))) : '-')
      const sq = (currentResult.sq_um ? (unit === 'mm' ? (currentResult.sq_um / 1000).toFixed(4) : (unit === 'in' ? (currentResult.sq_um / 25400).toFixed(5) : currentResult.sq_um.toFixed(2))) : '-')
      const scrata = currentResult.scrata_rating || '-'
      rows.push([name, '-', '-', area, svr, sa, sq, scrata])
    }

    const csvContent = rows.map(r => r.map(c => `"${c}"`).join(',')).join('\n')
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const baseName = (currentResult.effective_name || selectedFile?.name || 'scan').replace(/\.[^/.]+$/, '')
    downloadDataUri(url, `${baseName}_surface_metrics.csv`)
    URL.revokeObjectURL(url)
  })
}

let isExportingPng = false
const exportPngAction = document.getElementById('export-png-action')
if (exportPngAction) {
  exportPngAction.addEventListener('click', () => {
    if (!currentResult || isExportingPng) return
    if (exportPopover) exportPopover.style.display = 'none'
    if (exportBtn) exportBtn.classList.remove('active')

    const baseName = (currentResult.effective_name || selectedFile?.name || 'scan').replace(/\.[^/.]+$/, '')
    if (currentViewMode === '3d-object') {
      if (pointCloudViewer && typeof pointCloudViewer.getScreenshotDataURL === 'function') {
        const dataUrl = pointCloudViewer.getScreenshotDataURL()
        downloadDataUri(dataUrl, `${baseName}_3d_model.png`)
      }
    } else {
      const target = (currentResult.is_3d && currentResult.patches && activePatchIndex >= 0)
        ? currentResult.patches[activePatchIndex]
        : currentResult
      isExportingPng = true
      const p = exportScientificHeatmap(target, baseName)
      if (p && typeof p.finally === 'function') {
        p.finally(() => { isExportingPng = false })
      } else {
        setTimeout(() => { isExportingPng = false }, 1200)
      }
    }
  })
}

// CAD Stepper Number Inputs
document.querySelectorAll('.stepper-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const targetId = btn.dataset.target
    const input = document.getElementById(targetId)
    if (!input) return
    const step = parseFloat(input.step) || 1
    const min = input.min !== '' ? parseFloat(input.min) : -Infinity
    const max = input.max !== '' ? parseFloat(input.max) : Infinity
    let val = parseFloat(input.value) || 0
    if (btn.classList.contains('stepper-inc')) {
      val = Math.min(max, +(val + step).toFixed(4))
    } else {
      val = Math.max(min, +(val - step).toFixed(4))
    }
    input.value = val
    input.dispatchEvent(new Event('change'))
  })
})

// Unified HUD Camera Reset / Reorient
const hudCamReset = document.getElementById('hud-cam-reset')
if (hudCamReset) {
  hudCamReset.addEventListener('click', () => {
    if (currentViewMode === '3d-object') {
      if (pointCloudViewer) {
        pointCloudViewer.setCameraView('iso')
      }
    } else if (currentViewMode === '3d-surface') {
      const currentFaceKey = (currentResult && currentResult.is_3d && activePatchIndex >= 0)
        ? `patch_${activePatchIndex}`
        : 'single_surface'
      surfaceCameraMap.delete(currentFaceKey)
      const chartElem = document.getElementById('chart-container')
      if (window.Plotly && chartElem) {
        const target = (currentResult && currentResult.is_3d && activePatchIndex >= 0 && currentResult.patches)
          ? currentResult.patches[activePatchIndex]
          : currentResult
        const numRows = target ? (target.grid_height || (target.grid_svr ? target.grid_svr.length : 1)) : 1
        const numCols = target ? (target.grid_width || (target.grid_svr && target.grid_svr[0] ? target.grid_svr[0].length : 1)) : 1
        const pitch = target ? (typeof target.pitch_mm === 'number' ? target.pitch_mm : 0.2) : 0.2
        const xSpan = (numCols > 1 ? (numCols - 1) * pitch : 1)
        const ySpan = (numRows > 1 ? (numRows - 1) * pitch : 1)
        const aspectY = Math.max(0.2, Math.min(5.0, ySpan / Math.max(1e-3, xSpan)))
        let aspectZ = 0.22
        if (currentZExaggeration === 1) aspectZ = 0.05
        else if (currentZExaggeration === 10) aspectZ = 0.14
        else if (currentZExaggeration === 25) aspectZ = 0.24
        else if (currentZExaggeration === 50) aspectZ = 0.44
        else aspectZ = Math.max(0.02, Math.min(0.6, 0.24 * (currentZExaggeration / 25.0)))
        const chartCardElem = document.querySelector('.chart-card')
        const contW = (chartCardElem && chartCardElem.clientWidth) || chartElem.clientWidth || 900
        const contH = chartElem.clientHeight || (chartCardElem && chartCardElem.clientHeight) || 600
        const fitScale = computeFitScale(aspectY, contW, contH)
        const fitEyeZ = computeFitEyeDistance(aspectY, contW, contH)
        Plotly.relayout(chartElem, {
          'scene.camera': {
            eye: { x: 0.0, y: 0.0001, z: fitEyeZ },
            up: { x: 0.0, y: 1.0, z: 0.0 },
            center: { x: 0, y: 0, z: 0 },
            projection: { type: 'orthographic' }
          },
          'scene.aspectratio': {
            x: fitScale,
            y: +(aspectY * fitScale).toFixed(3),
            z: +(aspectZ * fitScale).toFixed(3)
          }
        })
      }
    }
  })
}

// Collapsible Bottom Data Dock
const dockToggleBtn = document.getElementById('dock-toggle-btn')
const bottomDock = document.getElementById('bottom-dock')
const dockHeader = document.querySelector('.dock-header')

if (dockToggleBtn && bottomDock) {
  dockToggleBtn.addEventListener('click', e => {
    e.stopPropagation()
    bottomDock.classList.toggle('expanded')
    window.dispatchEvent(new Event('resize'))
  })
}

if (dockHeader && bottomDock) {
  dockHeader.addEventListener('click', e => {
    if (e.target.closest('.tab-btn') || e.target.closest('.dock-arrow-btn')) return
    bottomDock.classList.toggle('expanded')
    window.dispatchEvent(new Event('resize'))
  })
}

// Window-wide drag and drop for scan files onto the 3D canvas
window.addEventListener('dragover', e => {
  e.preventDefault()
})
window.addEventListener('drop', e => {
  e.preventDefault()
  if (isAnalyzing) return
  if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
    handleFileSelect(e.dataTransfer.files[0])
  }
})
