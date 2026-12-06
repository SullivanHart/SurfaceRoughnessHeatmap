// High-Performance Native WebGL Point Cloud Viewer for SurfInspect
// Renders 1M+ 3D points at 60 FPS with hardware Z-buffer depth testing

class PointCloudViewer {
  constructor (canvas, options = {}) {
    this.canvas = canvas
    this.gl =
      canvas.getContext('webgl', {
        antialias: true,
        depth: true,
        alpha: false,
        preserveDrawingBuffer: true
      }) ||
      canvas.getContext('experimental-webgl', {
        antialias: true,
        depth: true,
        alpha: false,
        preserveDrawingBuffer: true
      })

    if (!this.gl) {
      console.error('WebGL is not supported on this browser/GPU.')
      return
    }

    this.onFaceClick = options.onFaceClick || null
    this.onCameraUserInteraction = options.onCameraUserInteraction || null
    this.isDark = true
    this.pointSize = 0.5
    this.activePatchIndex = 0
    this.showUnassigned = true
    this.showHeatmap = true
    this.autofitLegend = false
    this.abnormalityMode = 0.0

    // Camera & Orbit state (supports smooth inertia damping)
    this.target = [0, 0, 0]
    this.currentTarget = [0, 0, 0]
    this.distance = 150
    this.targetDistance = 150
    this.theta = -Math.PI / 4 // Azimuth angle
    this.targetTheta = -Math.PI / 4
    this.phi = Math.PI / 3.2 // Polar angle from Z up
    this.targetPhi = Math.PI / 3.2
    this.up = [0, 0, 1]

    // Animation & Render loop state
    this.renderRequested = false
    this.dampingActive = false
    this.animating = null

    // Face centroids and metadata for picking
    this.facesMeta = []
    this.totalPoints = 0
    this.contextLost = false
    this.lastResult = null

    this.initGL()
    this.initEvents()
  }

  initGL () {
    const gl = this.gl

    const vsSource = `
      attribute vec3 aPosition;
      attribute vec3 aColor;
      attribute float aPatchIndex;
      attribute float aSvr;
      attribute float aIsAbnormal;

      uniform mat4 uMVP;
      uniform float uPointSize;
      uniform float uActivePatchIndex;
      uniform float uShowUnassigned;
      uniform float uShowHeatmap;
      uniform float uSvrMin;
      uniform float uSvrMax;
      uniform float uColormapType; // 0 = Viridis, 1 = Jet, 2 = Plasma, 3 = Inferno
      uniform float uAbnormalityMode; // 0 = all, 1 = without abnormalities, 2 = just abnormalities

      varying vec3 vColor;

      vec3 viridisColormap(float t) {
        t = clamp(t, 0.0, 1.0);
        const vec3 c0 = vec3(0.2777273, 0.0054073, 0.3340998);
        const vec3 c1 = vec3(0.1050195, 1.4046116, 1.3845902);
        const vec3 c2 = vec3(-0.3308618, 0.2148783, 0.0950952);
        const vec3 c3 = vec3(-4.6342305, -5.7991010, -19.3324188);
        const vec3 c4 = vec3(6.2282699, 14.1799333, 56.6905526);
        const vec3 c5 = vec3(4.7763850, -13.7451454, -65.3530327);
        const vec3 c6 = vec3(-5.4354559, 4.6458526, 26.3124352);
        return c0 + t*(c1 + t*(c2 + t*(c3 + t*(c4 + t*(c5 + t*c6)))));
      }

      vec3 jetColormap(float t) {
        t = clamp(t, 0.0, 1.0);
        float r = clamp(1.5 - abs(4.0 * t - 3.0), 0.0, 1.0);
        float g = clamp(1.5 - abs(4.0 * t - 2.0), 0.0, 1.0);
        float b = clamp(1.5 - abs(4.0 * t - 1.0), 0.0, 1.0);
        return vec3(r, g, b);
      }

      vec3 plasmaColormap(float t) {
        t = clamp(t, 0.0, 1.0);
        const vec3 c0 = vec3(0.058, 0.031, 0.529);
        const vec3 c1 = vec3(0.793, 0.043, 0.827);
        const vec3 c2 = vec3(0.976, 0.431, 0.286);
        const vec3 c3 = vec3(0.941, 0.976, 0.129);
        if (t < 0.33) return mix(c0, c1, t / 0.33);
        if (t < 0.66) return mix(c1, c2, (t - 0.33) / 0.33);
        return mix(c2, c3, (t - 0.66) / 0.34);
      }

      vec3 infernoColormap(float t) {
        t = clamp(t, 0.0, 1.0);
        const vec3 c0 = vec3(0.001, 0.001, 0.016);
        const vec3 c1 = vec3(0.341, 0.063, 0.424);
        const vec3 c2 = vec3(0.737, 0.216, 0.329);
        const vec3 c3 = vec3(0.969, 0.612, 0.071);
        const vec3 c4 = vec3(0.988, 1.0, 0.643);
        if (t < 0.25) return mix(c0, c1, t / 0.25);
        if (t < 0.50) return mix(c1, c2, (t - 0.25) / 0.25);
        if (t < 0.75) return mix(c2, c3, (t - 0.50) / 0.25);
        return mix(c3, c4, (t - 0.75) / 0.25);
      }

      void main() {
        bool isInvalidOfActive = (aPatchIndex < -9.5 && (abs(aPatchIndex + 10.0 + uActivePatchIndex) < 0.1 || uActivePatchIndex < 0.0));
        bool isGlobalUnassigned = (aPatchIndex < -1.5 && aPatchIndex > -9.5);

        if ((isInvalidOfActive || isGlobalUnassigned) && (uShowUnassigned < 0.5 || uAbnormalityMode > 1.5)) {
          gl_Position = vec4(2.0, 2.0, 2.0, 0.0);
          gl_PointSize = 0.0;
          vColor = vec3(0.0);
          return;
        }

        bool isSelf = abs(aPatchIndex - uActivePatchIndex) < 0.1;
        bool isOverview = (uActivePatchIndex < -0.5);

        vec3 baseColor;
        if (uShowHeatmap > 0.5) {
          if (aPatchIndex >= -0.5 && aSvr >= 0.0) {
            float span = max(uSvrMax - uSvrMin, 0.001);
            float normSvr = clamp((aSvr - uSvrMin) / span, 0.0, 1.0);
            if (uColormapType > 2.5) {
              baseColor = infernoColormap(normSvr);
            } else if (uColormapType > 1.5) {
              baseColor = plasmaColormap(normSvr);
            } else if (uColormapType > 0.5) {
              baseColor = jetColormap(normSvr);
            } else {
              baseColor = viridisColormap(normSvr);
            }
          } else {
            // Neutral metallic base scan color for unassigned/unsegmented part geometry
            baseColor = vec3(0.68, 0.72, 0.78);
          }
        } else {
          baseColor = aColor;
        }

        // Abnormality view filtering (0 = all, 1 = without [greyed], 2 = only [normal ghosted])
        float pointScale = 1.0;
        if (uAbnormalityMode > 0.5 && uAbnormalityMode < 1.5) {
          if (aIsAbnormal > 0.5) {
            baseColor = vec3(0.48, 0.52, 0.58);
          }
        } else if (uAbnormalityMode > 1.5) {
          if (aIsAbnormal <= 0.5) {
            baseColor = vec3(0.32, 0.35, 0.40);
            pointScale = 0.85;
          }
        }

        // Selected face highlighting vs context part geometry
        if (!isOverview) {
          if (isSelf) {
            vColor = baseColor;
            pointScale = 1.35;
          } else if (isGlobalUnassigned) {
            vColor = vec3(0.55, 0.59, 0.65);
            pointScale = 0.95;
          } else {
            vColor = mix(baseColor, vec3(0.35, 0.38, 0.44), 0.60);
            pointScale = 0.85;
          }
        } else {
          vColor = baseColor;
        }

        gl_Position = uMVP * vec4(aPosition, 1.0);
        gl_PointSize = uPointSize * pointScale;
      }
    `

    const fsSource = `
      precision mediump float;
      varying vec3 vColor;

      void main() {
        gl_FragColor = vec4(vColor, 1.0);
      }
    `

    const vs = this.compileShader(gl.VERTEX_SHADER, vsSource)
    const fs = this.compileShader(gl.FRAGMENT_SHADER, fsSource)
    const program = gl.createProgram()
    gl.attachShader(program, vs)
    gl.attachShader(program, fs)
    gl.linkProgram(program)

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.error('Shader link failed:', gl.getProgramInfoLog(program))
      return
    }

    this.program = program
    this.attribs = {
      position: gl.getAttribLocation(program, 'aPosition'),
      color: gl.getAttribLocation(program, 'aColor'),
      patchIndex: gl.getAttribLocation(program, 'aPatchIndex'),
      svr: gl.getAttribLocation(program, 'aSvr'),
      isAbnormal: gl.getAttribLocation(program, 'aIsAbnormal')
    }

    this.uniforms = {
      mvp: gl.getUniformLocation(program, 'uMVP'),
      pointSize: gl.getUniformLocation(program, 'uPointSize'),
      activePatchIndex: gl.getUniformLocation(program, 'uActivePatchIndex'),
      showUnassigned: gl.getUniformLocation(program, 'uShowUnassigned'),
      showHeatmap: gl.getUniformLocation(program, 'uShowHeatmap'),
      svrMin: gl.getUniformLocation(program, 'uSvrMin'),
      svrMax: gl.getUniformLocation(program, 'uSvrMax'),
      colormapType: gl.getUniformLocation(program, 'uColormapType'),
      abnormalityMode: gl.getUniformLocation(program, 'uAbnormalityMode')
    }

    // Hardware depth testing setup: Ensures nearest faces strictly occlude farther faces!
    gl.enable(gl.DEPTH_TEST)
    gl.depthFunc(gl.LEQUAL)
    gl.depthMask(true)
    gl.disable(gl.BLEND)

    // Create GPU Buffers
    this.posBuffer = gl.createBuffer()
    this.colorBuffer = gl.createBuffer()
    this.patchBuffer = gl.createBuffer()
    this.svrBuffer = gl.createBuffer()
    this.abnormalBuffer = gl.createBuffer()
  }

  compileShader (type, source) {
    const gl = this.gl
    const shader = gl.createShader(type)
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.error('Shader compile error:', gl.getShaderInfoLog(shader))
      gl.deleteShader(shader)
      return null
    }
    return shader
  }

  setData (result) {
    if (!result) return
    this.lastResult = result
    this.abnormalityMode = 0.0
    if (!this.gl || this.contextLost) return
    const gl = this.gl

    const FACE_PALETTE_RGB = [
      [0.784, 0.063, 0.180], // Cardinal Red (#c8102e)
      [0.145, 0.388, 0.922], // Royal Blue (#2563eb)
      [0.086, 0.639, 0.290], // Emerald Green (#16a34a)
      [0.961, 0.620, 0.043], // Amber (#f59e0b)
      [0.545, 0.361, 0.965], // Violet (#8b5cf6)
      [0.024, 0.714, 0.831], // Cyan (#06b6d4)
      [0.925, 0.282, 0.600], // Pink (#ec4899)
      [0.063, 0.725, 0.506]  // Teal (#10b981)
    ]

    let allPos = []
    let allCol = []
    let allPatch = []
    let allSvr = []
    let allAbnormal = []
    this.facesMeta = []

    if (result.is_3d && result.patches && result.patches.length > 0) {
      result.patches.forEach((patch, idx) => {
        let f32 = patch.sample_points || patch.sample_points_f32 || null
        if (!f32 && patch.sample_points_3d && patch.sample_points_3d.length > 0) {
          const pts = patch.sample_points_3d
          f32 = new Float32Array(pts.length * 3)
          for (let i = 0; i < pts.length; i++) {
            f32[i * 3] = pts[i][0]
            f32[i * 3 + 1] = pts[i][1]
            f32[i * 3 + 2] = pts[i][2]
          }
        }

        if (!f32 || f32.length === 0) return

        const ptCount = f32.length / 3
        const rgb = FACE_PALETTE_RGB[idx % FACE_PALETTE_RGB.length]
        const colors = new Float32Array(ptCount * 3)
        const patches = new Float32Array(ptCount)
        const abnF32 = new Float32Array(ptCount)
        let abn = patch.sample_abnormal || null
        if (abn && abn.length === ptCount) {
          for (let i = 0; i < ptCount; i++) abnF32[i] = abn[i] ? 1.0 : 0.0
        }
        for (let i = 0; i < ptCount; i++) {
          colors[i * 3] = rgb[0]
          colors[i * 3 + 1] = rgb[1]
          colors[i * 3 + 2] = rgb[2]
          patches[i] = idx
        }

        let svrs = patch.sample_svr || patch.sample_svr_f32 || null
        let minS = Infinity, maxS = -Infinity
        if (svrs && svrs.length > 0) {
          const validS = []
          for (let i = 0; i < svrs.length; i++) {
            if (svrs[i] > 0) validS.push(svrs[i])
          }
          if (validS.length > 20) {
            validS.sort((a, b) => a - b)
            minS = validS[Math.floor(validS.length * 0.02)]
            maxS = validS[Math.floor(validS.length * 0.98)]
          } else if (validS.length > 0) {
            minS = Math.min(...validS)
            maxS = Math.max(...validS)
          }
        }
        if (!svrs || svrs.length !== ptCount) {
          svrs = new Float32Array(ptCount).fill(patch.svr_um || 10.0)
        }
        if (!isFinite(minS) || !isFinite(maxS) || maxS <= minS) {
          minS = patch.svr_um ? patch.svr_um * 0.5 : 10.0
          maxS = patch.svr_um ? patch.svr_um * 1.5 : 100.0
        }

        allPos.push(f32)
        allCol.push(colors)
        allPatch.push(patches)
        allSvr.push(svrs)
        allAbnormal.push(abnF32)

        // Invalid / peeled edge points belonging specifically to this face
        let invF32 = patch.invalid_points || patch.invalid_points_f32 || null
        if (!invF32 && patch.invalid_points_3d && patch.invalid_points_3d.length > 0) {
          const invPts = patch.invalid_points_3d
          invF32 = new Float32Array(invPts.length * 3)
          for (let i = 0; i < invPts.length; i++) {
            invF32[i * 3] = invPts[i][0]
            invF32[i * 3 + 1] = invPts[i][1]
            invF32[i * 3 + 2] = invPts[i][2]
          }
        }

        if (invF32 && invF32.length > 0) {
          const invCount = invF32.length / 3
          const invColors = new Float32Array(invCount * 3)
          const invPatches = new Float32Array(invCount)
          const invSvrs = new Float32Array(invCount).fill(-1.0)
          for (let i = 0; i < invCount; i++) {
            invColors[i * 3] = 0.65
            invColors[i * 3 + 1] = 0.68
            invColors[i * 3 + 2] = 0.74
            invPatches[i] = -(idx + 10.0)
          }
          allPos.push(invF32)
          allCol.push(invColors)
          allPatch.push(invPatches)
          allSvr.push(invSvrs)
          allAbnormal.push(new Float32Array(invCount))
        }

        let centroid = patch.centroid
        if (!centroid && patch.sample_points_3d && patch.sample_points_3d.length > 0) {
          const pts = patch.sample_points_3d
          let sx = 0, sy = 0, sz = 0
          for (let i = 0; i < pts.length; i++) {
            sx += pts[i][0]; sy += pts[i][1]; sz += pts[i][2]
          }
          centroid = [sx / pts.length, sy / pts.length, sz / pts.length]
        }

        const pickStep = Math.max(1, Math.floor(ptCount / 60))
        const pickPoints = []
        for (let pIdx = 0; pIdx < ptCount; pIdx += pickStep) {
          pickPoints.push([f32[pIdx * 3], f32[pIdx * 3 + 1], f32[pIdx * 3 + 2]])
        }
        if (centroid) pickPoints.push(centroid)

        this.facesMeta.push({
          patchId: patch.patch_id || idx + 1,
          name: patch.name || `Face ${idx + 1}`,
          centroid: centroid || [0, 0, 0],
          pickPoints: pickPoints,
          normal: patch.normal || patch.plane_normal || null,
          pointCount: ptCount,
          minSvr: minS,
          maxSvr: maxS
        })
      })

      let globalMin = Infinity, globalMax = -Infinity
      this.facesMeta.forEach(m => {
        if (m.minSvr < globalMin) globalMin = m.minSvr
        if (m.maxSvr > globalMax) globalMax = m.maxSvr
      })
      this.globalMinSvr = isFinite(globalMin) ? globalMin : 0.0
      this.globalMaxSvr = isFinite(globalMax) ? globalMax : 100.0

      // Unassigned / unprocessed points (edges, chamfers, unsegmented geometry) colored neutral grey
      let uF32 = result.unassigned_points_f32 || (result.unassigned_points instanceof Float32Array ? result.unassigned_points : null)
      if (!uF32 && result.unassigned_points_3d && result.unassigned_points_3d.length > 0) {
        const uPts = result.unassigned_points_3d
        uF32 = new Float32Array(uPts.length * 3)
        for (let i = 0; i < uPts.length; i++) {
          uF32[i * 3] = uPts[i][0]
          uF32[i * 3 + 1] = uPts[i][1]
          uF32[i * 3 + 2] = uPts[i][2]
        }
      }

      if (uF32 && uF32.length > 0) {
        const uCount = uF32.length / 3
        const uColors = new Float32Array(uCount * 3)
        const uPatches = new Float32Array(uCount).fill(-2.0)
        const uSvrs = new Float32Array(uCount).fill(-1.0)
        for (let i = 0; i < uCount; i++) {
          uColors[i * 3] = 0.65
          uColors[i * 3 + 1] = 0.68
          uColors[i * 3 + 2] = 0.74
        }
        allPos.push(uF32)
        allCol.push(uColors)
        allPatch.push(uPatches)
        allSvr.push(uSvrs)
        allAbnormal.push(new Float32Array(uCount))
      }
    } else {
      // Planar surface scan
      let f32 = result.sample_points || result.sample_points_f32 || null
      if (!f32 && result.sample_points_3d && result.sample_points_3d.length > 0) {
        const pts = result.sample_points_3d
        f32 = new Float32Array(pts.length * 3)
        for (let i = 0; i < pts.length; i++) {
          f32[i * 3] = pts[i][0]
          f32[i * 3 + 1] = pts[i][1]
          f32[i * 3 + 2] = pts[i][2]
        }
      }

      if (f32 && f32.length > 0) {
        const ptCount = f32.length / 3
        const colors = new Float32Array(ptCount * 3)
        const patches = new Float32Array(ptCount)
        const abnF32 = new Float32Array(ptCount)
        let abn = result.sample_abnormal || null
        if (abn && abn.length === ptCount) {
          for (let i = 0; i < ptCount; i++) abnF32[i] = abn[i] ? 1.0 : 0.0
        }
        let svrs = result.sample_svr || result.sample_svr_f32 || null
        let minS = Infinity, maxS = -Infinity
        if (svrs && svrs.length > 0) {
          const validS = []
          for (let i = 0; i < svrs.length; i++) {
            if (svrs[i] > 0) validS.push(svrs[i])
          }
          if (validS.length > 20) {
            validS.sort((a, b) => a - b)
            minS = validS[Math.floor(validS.length * 0.02)]
            maxS = validS[Math.floor(validS.length * 0.98)]
          } else if (validS.length > 0) {
            minS = Math.min(...validS)
            maxS = Math.max(...validS)
          }
        }
        if (!svrs || svrs.length !== ptCount) {
          svrs = new Float32Array(ptCount).fill(result.svr_um || 10.0)
        }

        if (typeof result.min_svr_um === 'number' && typeof result.max_svr_um === 'number' && result.max_svr_um > result.min_svr_um) {
          minS = result.min_svr_um
          maxS = result.max_svr_um
        } else if (!isFinite(minS) || !isFinite(maxS) || maxS <= minS) {
          minS = result.svr_um ? result.svr_um * 0.5 : 10.0
          maxS = result.svr_um ? result.svr_um * 1.5 : 100.0
        }

        this.globalMinSvr = minS
        this.globalMaxSvr = maxS

        for (let i = 0; i < ptCount; i++) {
          colors[i * 3] = 0.784
          colors[i * 3 + 1] = 0.063
          colors[i * 3 + 2] = 0.180
          patches[i] = 0
        }
        allPos.push(f32)
        allCol.push(colors)
        allPatch.push(patches)
        allSvr.push(svrs)
        allAbnormal.push(abnF32)

        let centroid = result.plane_centroid || [0, 0, 0]
        let normal = result.plane_normal || [0, 0, 1]

        this.facesMeta.push({
          patchId: 1,
          name: result.effective_name || 'Surface',
          centroid: centroid,
          normal: normal,
          pointCount: ptCount,
          minSvr: minS,
          maxSvr: maxS
        })
      }
    }

    if (allPos.length === 0) return

    this.lastResult = result

    // Merge arrays
    let totalLen = 0
    for (let i = 0; i < allPos.length; i++) totalLen += allPos[i].length
    const mergedPos = new Float32Array(totalLen)
    const mergedCol = new Float32Array(totalLen)
    const mergedPatch = new Float32Array(totalLen / 3)
    const mergedSvr = new Float32Array(totalLen / 3)
    const mergedAbnormal = new Float32Array(totalLen / 3)

    let offsetPos = 0
    let offsetPatch = 0
    for (let i = 0; i < allPos.length; i++) {
      mergedPos.set(allPos[i], offsetPos)
      mergedCol.set(allCol[i], offsetPos)
      mergedPatch.set(allPatch[i], offsetPatch)
      if (allSvr[i]) mergedSvr.set(allSvr[i], offsetPatch)
      if (allAbnormal[i]) mergedAbnormal.set(allAbnormal[i], offsetPatch)
      offsetPos += allPos[i].length
      offsetPatch += allPatch[i].length
    }

    this.totalPoints = totalLen / 3

    // Upload to GPU
    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuffer)
    gl.bufferData(gl.ARRAY_BUFFER, mergedPos, gl.STATIC_DRAW)

    gl.bindBuffer(gl.ARRAY_BUFFER, this.colorBuffer)
    gl.bufferData(gl.ARRAY_BUFFER, mergedCol, gl.STATIC_DRAW)

    gl.bindBuffer(gl.ARRAY_BUFFER, this.patchBuffer)
    gl.bufferData(gl.ARRAY_BUFFER, mergedPatch, gl.STATIC_DRAW)

    gl.bindBuffer(gl.ARRAY_BUFFER, this.svrBuffer)
    gl.bufferData(gl.ARRAY_BUFFER, mergedSvr, gl.STATIC_DRAW)

    gl.bindBuffer(gl.ARRAY_BUFFER, this.abnormalBuffer)
    gl.bufferData(gl.ARRAY_BUFFER, mergedAbnormal, gl.STATIC_DRAW)

    // Compute bounding box and auto-center camera
    let minX = Infinity, minY = Infinity, minZ = Infinity
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
    for (let i = 0; i < mergedPos.length; i += 3) {
      const x = mergedPos[i]
      const y = mergedPos[i + 1]
      const z = mergedPos[i + 2]
      if (x < minX) minX = x; if (x > maxX) maxX = x
      if (y < minY) minY = y; if (y > maxY) maxY = y
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z
    }

    this.bounds = { minX, minY, minZ, maxX, maxY, maxZ }
    this.target = [
      (minX + maxX) * 0.5,
      (minY + maxY) * 0.5,
      (minZ + maxZ) * 0.5
    ]
    this.currentTarget = [...this.target]

    const dx = maxX - minX
    const dy = maxY - minY
    const dz = maxZ - minZ
    this.radius = Math.hypot(dx, dy, dz) * 0.5
    this.distance = Math.max(10, this.radius * 3.1)
    this.targetDistance = this.distance
    this.theta = -Math.PI / 4
    this.targetTheta = this.theta
    this.phi = Math.PI / 3.2
    this.targetPhi = this.phi

    this.render()
  }

  setActivePatch (idx) {
    this.activePatchIndex = idx
    this.requestRender()
  }

  requestRender () {
    if (this.renderRequested) return
    this.renderRequested = true
    requestAnimationFrame(() => {
      this.renderRequested = false
      this.render()
    })
  }

  startDampingLoop () {
    if (this.dampingActive) return
    this.dampingActive = true

    const loop = () => {
      if (this.animating) {
        this.dampingActive = false
        return
      }

      const damping = 0.28 // Butter smooth damping
      const dTheta = this.targetTheta - this.theta
      const dPhi = this.targetPhi - this.phi
      const dDist = this.targetDistance - this.distance
      const dTx = this.target[0] - this.currentTarget[0]
      const dTy = this.target[1] - this.currentTarget[1]
      const dTz = this.target[2] - this.currentTarget[2]

      const needsUpdate =
        Math.abs(dTheta) > 0.0001 ||
        Math.abs(dPhi) > 0.0001 ||
        Math.abs(dDist) > 0.01 ||
        Math.abs(dTx) > 0.01 ||
        Math.abs(dTy) > 0.01 ||
        Math.abs(dTz) > 0.01

      if (needsUpdate) {
        this.theta += dTheta * damping
        this.phi += dPhi * damping
        this.distance += dDist * damping
        this.currentTarget[0] += dTx * damping
        this.currentTarget[1] += dTy * damping
        this.currentTarget[2] += dTz * damping
        this.render()
        requestAnimationFrame(loop)
      } else {
        this.theta = this.targetTheta
        this.phi = this.targetPhi
        this.distance = this.targetDistance
        this.currentTarget[0] = this.target[0]
        this.currentTarget[1] = this.target[1]
        this.currentTarget[2] = this.target[2]
        this.render()
        this.dampingActive = false
      }
    }
    requestAnimationFrame(loop)
  }

  animateCameraTo (targetTheta, targetPhi, targetDist, duration = 240) {
    if (this.animating) {
      cancelAnimationFrame(this.animating)
      this.animating = null
    }
    this.dampingActive = false

    const startTheta = this.theta
    const startPhi = this.phi
    const startDist = this.distance
    const startTime = performance.now()

    // Shortest angular path around cylinder
    let dTheta = (targetTheta - startTheta) % (2 * Math.PI)
    if (dTheta > Math.PI) dTheta -= 2 * Math.PI
    if (dTheta < -Math.PI) dTheta += 2 * Math.PI

    const dPhi = targetPhi - startPhi
    const dDist = targetDist - startDist

    const step = now => {
      const elapsed = now - startTime
      const progress = Math.min(1.0, elapsed / duration)
      // Smooth cubic ease-out
      const ease = 1 - Math.pow(1 - progress, 3)

      this.theta = startTheta + dTheta * ease
      this.targetTheta = this.theta
      this.phi = startPhi + dPhi * ease
      this.targetPhi = this.phi
      this.distance = startDist + dDist * ease
      this.targetDistance = this.distance
      this.render()

      if (progress < 1.0) {
        this.animating = requestAnimationFrame(step)
      } else {
        this.animating = null
        this.targetTheta = targetTheta
        this.targetPhi = targetPhi
        this.targetDistance = targetDist
      }
    }

    this.animating = requestAnimationFrame(step)
  }

  alignToFace (faceIdx) {
    if (!this.facesMeta || this.facesMeta.length === 0) return
    const idx = Math.max(0, Math.min(this.facesMeta.length - 1, faceIdx))
    const meta = this.facesMeta[idx]
    if (!meta) return

    let cx = 0, cy = 0, cz = 0
    if (this.bounds) {
      cx = (this.bounds.minX + this.bounds.maxX) * 0.5
      cy = (this.bounds.minY + this.bounds.maxY) * 0.5
      cz = (this.bounds.minZ + this.bounds.maxZ) * 0.5
      this.target = [cx, cy, cz]
      this.currentTarget = [cx, cy, cz]
    } else if (meta.centroid) {
      cx = meta.centroid[0]; cy = meta.centroid[1]; cz = meta.centroid[2]
      this.target = [cx, cy, cz]
      this.currentTarget = [cx, cy, cz]
    }

    let normal = meta.normal
    if (!normal || (normal[0] === 0 && normal[1] === 0 && normal[2] === 0)) {
      if (meta.centroid) {
        normal = [meta.centroid[0] - cx, meta.centroid[1] - cy, meta.centroid[2] - cz]
      }
    }

    if (normal) {
      let nx = normal[0], ny = normal[1], nz = normal[2]

      // Ensure normal vector points outward from part bounding center
      if (meta.centroid) {
        const outX = meta.centroid[0] - cx
        const outY = meta.centroid[1] - cy
        const outZ = meta.centroid[2] - cz
        const dot = nx * outX + ny * outY + nz * outZ
        if (dot < 0) {
          nx = -nx; ny = -ny; nz = -nz
        }
      }

      const len = Math.hypot(nx, ny, nz) || 1
      nx /= len; ny /= len; nz /= len

      const unz = Math.max(-0.9999, Math.min(0.9999, nz))
      const targetPhi = Math.max(0.02, Math.min(Math.PI - 0.02, Math.acos(unz)))
      const targetTheta = Math.atan2(ny, nx)
      const targetDist = Math.max(10, (this.radius || 50) * 3.1)

      this.animateCameraTo(targetTheta, targetPhi, targetDist, 280)
    }
  }

  resetCamera () {
    if (this.onCameraUserInteraction) this.onCameraUserInteraction()
    if (this.bounds) {
      this.target = [
        (this.bounds.minX + this.bounds.maxX) * 0.5,
        (this.bounds.minY + this.bounds.maxY) * 0.5,
        (this.bounds.minZ + this.bounds.maxZ) * 0.5
      ]
      this.currentTarget = [...this.target]
    }
    const targetDist = Math.max(10, (this.radius || 50) * 3.1)
    this.animateCameraTo(-Math.PI / 4, Math.PI / 3.2, targetDist, 240)
  }

  setCameraView (view) {
    if (this.bounds) {
      this.target = [
        (this.bounds.minX + this.bounds.maxX) * 0.5,
        (this.bounds.minY + this.bounds.maxY) * 0.5,
        (this.bounds.minZ + this.bounds.maxZ) * 0.5
      ]
      this.currentTarget = [...this.target]
    }
    const targetDist = Math.max(10, (this.radius || 50) * 3.1)
    let t = -Math.PI / 4, p = Math.PI / 3.2
    if (view === 'iso') {
      t = -Math.PI / 4
      p = Math.PI / 3.2
    } else if (view === 'top') {
      t = 0
      p = 0.02
    } else if (view === 'front') {
      t = -Math.PI / 2
      p = Math.PI / 2
    }
    this.animateCameraTo(t, p, targetDist, 240)
  }

  setPointSize (sz) {
    this.pointSize = Math.max(0.1, sz)
    this.render()
  }

  setTheme (isDark) {
    this.isDark = isDark
    this.requestRender()
  }

  setShowUnassigned (show) {
    this.showUnassigned = !!show
    this.requestRender()
  }

  setShowHeatmap (show) {
    this.showHeatmap = !!show
    this.requestRender()
  }

  setAutofitLegend (autofit) {
    this.autofitLegend = !!autofit
    this.requestRender()
  }

  getSvrRange () {
    if (!this.autofitLegend) {
      return { min: 0.0, max: 500.0 }
    }
    if (this.activePatchIndex >= 0 && this.facesMeta && this.facesMeta[this.activePatchIndex]) {
      const meta = this.facesMeta[this.activePatchIndex]
      return { min: meta.minSvr || 0.0, max: meta.maxSvr || 100.0 }
    }
    return {
      min: isFinite(this.globalMinSvr) ? this.globalMinSvr : 0.0,
      max: isFinite(this.globalMaxSvr) ? this.globalMaxSvr : 100.0
    }
  }

  initEvents () {
    const canvas = this.canvas
    let isDragging = false
    let dragMode = 0 // 0: orbit, 1: pan
    let startX = 0, startY = 0
    let lastX = 0, lastY = 0

    canvas.addEventListener('contextmenu', e => e.preventDefault())

    // WebGL Context Loss & Recovery handlers
    canvas.addEventListener('webglcontextlost', e => {
      e.preventDefault()
      this.contextLost = true
      if (this.animating) {
        cancelAnimationFrame(this.animating)
        this.animating = null
      }
      console.warn('WebGL context lost. Rendering paused.')
    })

    canvas.addEventListener('webglcontextrestored', () => {
      console.info('WebGL context restored. Reinitializing pipeline...')
      this.contextLost = false
      this.gl = this.canvas.getContext('webgl', {
        preserveDrawingBuffer: true,
        antialias: true,
        depth: true,
        alpha: false
      })
      if (!this.gl) return
      this.initGL()
      if (this.lastResult) {
        this.setData(this.lastResult)
      }
      this.render()
    })

    let lastMoveTime = performance.now()
    let velX = 0, velY = 0

    // High-performance pointer events with subpixel precision and momentum projection
    canvas.addEventListener('pointerdown', e => {
      if (this.animating) {
        cancelAnimationFrame(this.animating)
        this.animating = null
      }
      isDragging = true
      dragMode = (e.button === 2 || e.shiftKey) ? 1 : 0
      startX = e.clientX
      startY = e.clientY
      lastX = e.clientX
      lastY = e.clientY
      lastMoveTime = performance.now()
      velX = 0
      velY = 0
      canvas.style.cursor = 'grabbing'
      try {
        canvas.setPointerCapture(e.pointerId)
      } catch (err) {}
    })

    canvas.addEventListener('pointermove', e => {
      if (!isDragging) return
      const now = performance.now()
      const dt = Math.max(1, now - lastMoveTime)
      lastMoveTime = now

      const dx = e.clientX - lastX
      const dy = e.clientY - lastY
      velX = dx / dt
      velY = dy / dt
      lastX = e.clientX
      lastY = e.clientY

      if (dragMode === 0) {
        // Butter smooth orbit rotation
        this.targetTheta -= dx * 0.005
        this.targetPhi = Math.max(0.01, Math.min(Math.PI - 0.01, this.targetPhi - dy * 0.005))
      } else {
        // Butter smooth pan
        const panFactor = (this.radius * 0.0014) * (this.targetDistance / Math.max(1, this.radius * 2.0))
        const sinT = Math.sin(this.targetTheta), cosT = Math.cos(this.targetTheta)
        const sinP = Math.sin(this.targetPhi), cosP = Math.cos(this.targetPhi)

        const forward = [-sinP * cosT, -sinP * sinT, -cosP]
        const right = [-sinT, cosT, 0]
        const camUp = [
          right[1] * forward[2] - right[2] * forward[1],
          right[2] * forward[0] - right[0] * forward[2],
          right[0] * forward[1] - right[1] * forward[0]
        ]

        this.target[0] += (-dx * right[0] + dy * camUp[0]) * panFactor
        this.target[1] += (-dx * right[1] + dy * camUp[1]) * panFactor
        this.target[2] += (-dx * right[2] + dy * camUp[2]) * panFactor
      }

      if (Math.hypot(e.clientX - startX, e.clientY - startY) > 4) {
        if (this.onCameraUserInteraction) this.onCameraUserInteraction()
      }

      this.startDampingLoop()
    })

    const onPointerUp = e => {
      if (!isDragging) return
      isDragging = false
      canvas.style.cursor = 'grab'
      try {
        canvas.releasePointerCapture(e.pointerId)
      } catch (err) {}

      const dist = Math.hypot(e.clientX - startX, e.clientY - startY)
      if (dist < 6 && this.onFaceClick && this.facesMeta.length > 0) {
        this.handleClick(e)
      } else if (dist >= 6) {
        if (this.onCameraUserInteraction) this.onCameraUserInteraction()
        if (dragMode === 0) {
          // Momentum velocity handoff with critical damping decay
          const speed = Math.hypot(velX, velY)
          if (speed > 0.08) {
            const clampedSpeed = Math.min(speed, 2.0)
            const ratio = clampedSpeed / speed
            const projDx = velX * ratio * 45.0 * 0.005
            const projDy = velY * ratio * 45.0 * 0.005
            this.targetTheta -= projDx
            this.targetPhi = Math.max(0.01, Math.min(Math.PI - 0.01, this.targetPhi - projDy))
            this.startDampingLoop()
          }
        }
      }
    }

    canvas.addEventListener('pointerup', onPointerUp)
    canvas.addEventListener('pointercancel', onPointerUp)

    // Smooth wheel zoom with delta clamping and inertia damping
    canvas.addEventListener('wheel', e => {
      e.preventDefault()
      if (this.onCameraUserInteraction) this.onCameraUserInteraction()
      if (this.animating) {
        cancelAnimationFrame(this.animating)
        this.animating = null
      }
      const rawDelta = e.deltaY
      const delta = Math.max(-2, Math.min(2, rawDelta * 0.02))
      const zoomFactor = Math.exp(delta * 0.06)
      this.targetDistance = Math.max(this.radius * 0.15, Math.min(this.radius * 12.0, this.targetDistance * zoomFactor))
      this.startDampingLoop()
    }, { passive: false })

    canvas.addEventListener('dblclick', () => {
      this.resetCamera()
    })

    // Resize observer
    if (window.ResizeObserver) {
      new ResizeObserver(() => this.resize()).observe(canvas)
    }
  }

  handleClick (e) {
    if (!this.lastMVP || !this.facesMeta.length) return
    const rect = this.canvas.getBoundingClientRect()
    const mouseX = e.clientX - rect.left
    const mouseY = e.clientY - rect.top
    const w = this.canvas.clientWidth
    const h = this.canvas.clientHeight

    let bestIdx = -1
    let bestDist = Infinity

    this.facesMeta.forEach((meta, idx) => {
      const c = meta.centroid
      // Back-face check: if normal points away from camera eye, skip
      if (meta.normal && this.lastEye) {
        const toEyeX = this.lastEye[0] - c[0]
        const toEyeY = this.lastEye[1] - c[1]
        const toEyeZ = this.lastEye[2] - c[2]
        const dot = meta.normal[0] * toEyeX + meta.normal[1] * toEyeY + meta.normal[2] * toEyeZ
        if (dot < -0.05) return
      }

      // Check distance across all distributed face pickPoints
      const testPts = (meta.pickPoints && meta.pickPoints.length > 0) ? meta.pickPoints : [c]
      for (let i = 0; i < testPts.length; i++) {
        const v = this.project(testPts[i], this.lastMVP, w, h)
        if (v && v.z > 0 && v.z < 1) {
          const d = Math.hypot(v.x - mouseX, v.y - mouseY)
          if (d < bestDist && d < 120) {
            bestDist = d
            bestIdx = idx
          }
        }
      }
    })

    if (bestIdx >= 0) {
      this.onFaceClick(bestIdx)
    }
  }

  project (pos, m, w, h) {
    const x = pos[0], y = pos[1], z = pos[2]
    const clipW = m[3] * x + m[7] * y + m[11] * z + m[15]
    if (clipW <= 0) return null
    const clipX = (m[0] * x + m[4] * y + m[8] * z + m[12]) / clipW
    const clipY = (m[1] * x + m[5] * y + m[9] * z + m[13]) / clipW
    const clipZ = (m[2] * x + m[6] * y + m[10] * z + m[14]) / clipW
    return {
      x: (clipX * 0.5 + 0.5) * w,
      y: (1.0 - (clipY * 0.5 + 0.5)) * h,
      z: clipZ
    }
  }

  resize () {
    const canvas = this.canvas
    const dpr = Math.min(2.0, window.devicePixelRatio || 1)
    const cw = canvas.clientWidth || (canvas.parentElement ? canvas.parentElement.clientWidth : 0) || 800
    const ch = canvas.clientHeight || (canvas.parentElement ? canvas.parentElement.clientHeight : 0) || 500
    const w = Math.floor(cw * dpr)
    const h = Math.floor(ch * dpr)

    if (w > 0 && h > 0 && (canvas.width !== w || canvas.height !== h)) {
      canvas.width = w
      canvas.height = h
      if (this.gl) this.gl.viewport(0, 0, w, h)
      this.requestRender()
      return true
    }
    return false
  }

  render () {
    if (this.contextLost || !this.gl || !this.program || this.totalPoints === 0) return
    this.resize()
    const gl = this.gl
    if (this.canvas.width <= 0 || this.canvas.height <= 0) return

    gl.viewport(0, 0, this.canvas.width, this.canvas.height)

    const bg = this.isDark
      ? [20 / 255, 21 / 255, 26 / 255, 1.0]
      : [0.96, 0.96, 0.97, 1.0]

    gl.clearColor(bg[0], bg[1], bg[2], bg[3])
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)

    gl.useProgram(this.program)

    // Eye position in spherical coordinates (Z up)
    const sinPhi = Math.sin(this.phi)
    const cosPhi = Math.cos(this.phi)
    const sinTheta = Math.sin(this.theta)
    const cosTheta = Math.cos(this.theta)

    const center = this.currentTarget || this.target
    const eye = [
      center[0] + this.distance * sinPhi * cosTheta,
      center[1] + this.distance * sinPhi * sinTheta,
      center[2] + this.distance * cosPhi
    ]
    this.lastEye = eye

    const aspect = this.canvas.width / Math.max(1, this.canvas.height)
    const near = Math.max(0.1, this.distance * 0.05)
    const far = Math.max(500, this.distance * 10.0)

    const projMat = this.perspective(45 * Math.PI / 180, aspect, near, far)
    const viewMat = this.lookAt(eye, center, this.up)
    const mvpMat = this.multiply(projMat, viewMat)
    this.lastMVP = mvpMat

    gl.uniformMatrix4fv(this.uniforms.mvp, false, mvpMat)
    const dpr = Math.min(2.0, window.devicePixelRatio || 1)
    let pointPx = 4.0 * dpr
    if (this.pointSize <= 0.3) {
      pointPx = 2.5 * dpr
    } else if (this.pointSize <= 0.6) {
      pointPx = 4.2 * dpr
    } else {
      pointPx = 6.5 * dpr
    }
    gl.uniform1f(this.uniforms.pointSize, pointPx)
    gl.uniform1f(this.uniforms.activePatchIndex, this.activePatchIndex)
    gl.uniform1f(this.uniforms.showUnassigned, this.showUnassigned ? 1.0 : 0.0)
    if (this.uniforms.showHeatmap) {
      gl.uniform1f(this.uniforms.showHeatmap, this.showHeatmap !== false ? 1.0 : 0.0)
    }

    const { min: svrMin, max: svrMax } = this.getSvrRange()
    if (this.uniforms.svrMin) gl.uniform1f(this.uniforms.svrMin, svrMin)
    if (this.uniforms.svrMax) gl.uniform1f(this.uniforms.svrMax, svrMax)
    if (this.uniforms.colormapType) {
      gl.uniform1f(this.uniforms.colormapType, this.colormapType !== undefined ? this.colormapType : 1.0)
    }
    if (this.uniforms.abnormalityMode) {
      gl.uniform1f(this.uniforms.abnormalityMode, this.abnormalityMode !== undefined ? this.abnormalityMode : 0.0)
    }

    // Bind Buffers
    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuffer)
    gl.enableVertexAttribArray(this.attribs.position)
    gl.vertexAttribPointer(this.attribs.position, 3, gl.FLOAT, false, 0, 0)

    gl.bindBuffer(gl.ARRAY_BUFFER, this.colorBuffer)
    gl.enableVertexAttribArray(this.attribs.color)
    gl.vertexAttribPointer(this.attribs.color, 3, gl.FLOAT, false, 0, 0)

    gl.bindBuffer(gl.ARRAY_BUFFER, this.patchBuffer)
    gl.enableVertexAttribArray(this.attribs.patchIndex)
    gl.vertexAttribPointer(this.attribs.patchIndex, 1, gl.FLOAT, false, 0, 0)

    if (this.attribs.svr >= 0 && this.svrBuffer) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.svrBuffer)
      gl.enableVertexAttribArray(this.attribs.svr)
      gl.vertexAttribPointer(this.attribs.svr, 1, gl.FLOAT, false, 0, 0)
    }

    if (this.attribs.isAbnormal >= 0 && this.abnormalBuffer) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.abnormalBuffer)
      gl.enableVertexAttribArray(this.attribs.isAbnormal)
      gl.vertexAttribPointer(this.attribs.isAbnormal, 1, gl.FLOAT, false, 0, 0)
    }

    // Fast Single GPU Draw Call for ALL raw points!
    gl.drawArrays(gl.POINTS, 0, this.totalPoints)
  }

  setAbnormalityMode (mode) {
    let m = 0.0
    if (typeof mode === 'number') m = mode
    else if (mode === 'filtered' || mode === 'without') m = 1.0
    else if (mode === 'only') m = 2.0
    this.abnormalityMode = m
    this.requestRender()
  }

  perspective (fovRad, aspect, near, far) {
    const f = 1.0 / Math.tan(fovRad / 2)
    const nf = 1 / (near - far)
    return new Float32Array([
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (far + near) * nf, -1,
      0, 0, 2 * far * near * nf, 0
    ])
  }

  lookAt (eye, center, up) {
    let z0 = eye[0] - center[0]
    let z1 = eye[1] - center[1]
    let z2 = eye[2] - center[2]
    let len = 1 / (Math.hypot(z0, z1, z2) || 1)
    z0 *= len; z1 *= len; z2 *= len

    let upX = up[0], upY = up[1], upZ = up[2]

    // Cross product up x z
    let x0 = upY * z2 - upZ * z1
    let x1 = upZ * z0 - upX * z2
    let x2 = upX * z1 - upY * z0
    let xLen = Math.hypot(x0, x1, x2)
    if (xLen < 1e-6) {
      x0 = -Math.sin(this.theta || 0)
      x1 = Math.cos(this.theta || 0)
      x2 = 0
    } else {
      x0 /= xLen; x1 /= xLen; x2 /= xLen
    }

    // Cross product z x right
    let y0 = z1 * x2 - z2 * x1
    let y1 = z2 * x0 - z0 * x2
    let y2 = z0 * x1 - z1 * x0
    let yLen = Math.hypot(y0, y1, y2) || 1
    y0 /= yLen; y1 /= yLen; y2 /= yLen

    return new Float32Array([
      x0, y0, z0, 0,
      x1, y1, z1, 0,
      x2, y2, z2, 0,
      -(x0 * eye[0] + x1 * eye[1] + x2 * eye[2]),
      -(y0 * eye[0] + y1 * eye[1] + y2 * eye[2]),
      -(z0 * eye[0] + z1 * eye[1] + z2 * eye[2]),
      1
    ])
  }

  setPalette (paletteName) {
    this.paletteName = paletteName || 'Jet'
    const lower = this.paletteName.toLowerCase()
    if (lower === 'viridis') {
      this.colormapType = 0.0
    } else if (lower === 'plasma') {
      this.colormapType = 2.0
    } else if (lower === 'inferno') {
      this.colormapType = 3.0
    } else {
      this.colormapType = 1.0 // Jet / Rainbow
    }
    this.render()
  }

  getScreenshotDataURL () {
    this.render()
    return this.canvas.toDataURL('image/png')
  }

  multiply (a, b) {
    const out = new Float32Array(16)
    for (let i = 0; i < 4; i++) {
      const ai0 = a[i], ai1 = a[i + 4], ai2 = a[i + 8], ai3 = a[i + 12]
      out[i] = ai0 * b[0] + ai1 * b[1] + ai2 * b[2] + ai3 * b[3]
      out[i + 4] = ai0 * b[4] + ai1 * b[5] + ai2 * b[6] + ai3 * b[7]
      out[i + 8] = ai0 * b[8] + ai1 * b[9] + ai2 * b[10] + ai3 * b[11]
      out[i + 12] = ai0 * b[12] + ai1 * b[13] + ai2 * b[14] + ai3 * b[15]
    }
    return out
  }
}

if (typeof window !== 'undefined') {
  window.PointCloudViewer = PointCloudViewer
}
