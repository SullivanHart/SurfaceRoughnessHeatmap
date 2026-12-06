// Surface Roughness Analysis Background Web Worker
importScripts('https://cdn.jsdelivr.net/pyodide/v0.27.2/full/pyodide.js')

let pyodideReady = false
let pyodide = null
let pyodideInitPromise = null

self.reportProgress = function (percent, text) {
  self.postMessage({ type: 'progress', percent: percent, text: text })
}

function initPyodide () {
  if (pyodideReady) return Promise.resolve(pyodide)
  if (pyodideInitPromise) return pyodideInitPromise

  pyodideInitPromise = (async () => {
    try {
      postMessage({ type: 'status', text: 'Initializing runtime...' })
      pyodide = await loadPyodide({
        indexURL: 'https://cdn.jsdelivr.net/pyodide/v0.27.2/full/'
      })

      postMessage({ type: 'status', text: 'Loading numerical packages...' })
      await pyodide.loadPackage(['numpy', 'scipy'])

      postMessage({
        type: 'status',
        text: 'Loading svr-roughness metrology engine...'
      })

      const isLocal = ['localhost', '127.0.0.1', '0.0.0.0'].includes(self.location.hostname) ||
                      self.location.hostname.startsWith('192.168.') ||
                      self.location.hostname.startsWith('10.') ||
                      self.location.hostname.endsWith('.local')

      const extractPkg = (buf, vfsPath) => {
        pyodide.FS.writeFile(vfsPath, new Uint8Array(buf))
        pyodide.globals.set('_pkg_archive_path', vfsPath)
        pyodide.runPython(`
import sys, zipfile
target_dir = next((p for p in sys.path if "site-packages" in p), "/lib/python3.12/site-packages")
with zipfile.ZipFile(_pkg_archive_path) as zf:
    zf.extractall(target_dir)
if target_dir not in sys.path:
    sys.path.insert(0, target_dir)
`)
      }

      if (isLocal) {
        postMessage({
          type: 'status',
          text: 'Loading live svr-roughness from directory next to it...'
        })
        const localPkgUrl = new URL('api/local-package.zip?v=' + Date.now(), self.location.href).href
        const resp = await fetch(localPkgUrl, { cache: 'no-store' })
        if (!resp.ok) {
          throw new Error(`Failed to load local svr-roughness from directory next to it: HTTP ${resp.status} ${resp.statusText}`)
        }
        extractPkg(await resp.arrayBuffer(), '/home/pyodide/svr_roughness_local.zip')
        console.log('[Worker] Loaded live svr-roughness from directory next to it')
      } else {
        postMessage({
          type: 'status',
          text: 'Loading bundled svr-roughness wheel...'
        })
        const whlUrl = new URL('svr_roughness-latest-py3-none-any.whl', self.location.href).href
        const resp = await fetch(whlUrl)
        if (!resp.ok) {
          throw new Error(`Failed to load bundled wheel (${whlUrl}): HTTP ${resp.status} ${resp.statusText}`)
        }
        extractPkg(await resp.arrayBuffer(), '/home/pyodide/engine.whl')
        console.log('[Worker] Loaded bundled wheel from site build: svr_roughness-latest-py3-none-any.whl')
      }

    // Setup Python analysis helper
    pyodide.runPython(`
import sys
import io
import time
import json
import gzip
import zipfile
from pathlib import Path
import numpy as np
import js

_last_binary_payload = None

def report(pct, text):
    try:
        js.reportProgress(pct, text)
    except Exception:
        pass

from svr_roughness.algorithm import analyze_pure_python, compute_heatmap_grid, interpolate_heatmap_at_points
from svr_roughness.config import RoughnessConfig
from svr_roughness.io import load_points
from svr_roughness.result import format_report, RoughnessResult, PlaneFit

from svr_roughness.decomposition import DecompositionConfig, decompose_3d_object, is_planar_surface

def decompress_if_needed(raw_bytes, file_name):
    lower = file_name.lower()
    if raw_bytes.startswith(b"\\x1f\\x8b"):
        return gzip.decompress(raw_bytes), file_name[:-3] if lower.endswith(".gz") else file_name
    if raw_bytes.startswith(b"PK\\x03\\x04"):
        with zipfile.ZipFile(io.BytesIO(raw_bytes)) as zf:
            exts = {".ply", ".pcd", ".stl", ".obj", ".csv", ".tsv", ".xyz", ".txt", ".npy", ".npz"}
            candidates = [n for n in zf.namelist() if Path(n).suffix.lower() in exts and not Path(n).name.startswith(".")]
            if not candidates:
                raise ValueError("Zip archive contains no supported 3D scan files")
            return zf.read(candidates[0]), Path(candidates[0]).name
    return raw_bytes, file_name

def _run_analysis_payload_impl(file_path_str, file_name, grid_mm, short_cutoff_mm, long_cutoff_mm, gaussian_mesh):
    global _last_binary_payload
    _last_binary_payload = None
    t0 = time.perf_counter()
    report(8, "Reading scan data...")
    path = Path(file_path_str)

    with path.open("rb") as f:
        head = f.read(4)

    if head.startswith(b"\\x1f\\x8b") or head.startswith(b"PK\\x03\\x04"):
        raw_bytes = path.read_bytes()
        file_bytes, eff_name = decompress_if_needed(raw_bytes, file_name)
        suffix = Path(eff_name).suffix.lower()
        scan_path = Path("/home/pyodide/temp_scan" + suffix)
        scan_path.write_bytes(file_bytes)
        if path.exists():
            path.unlink()
    else:
        scan_path = path
        eff_name = file_name

    t_decomp = time.perf_counter()
    report(12, f"Parsing 3D coordinates ({eff_name})...")
    try:
        pts = load_points(scan_path)
    finally:
        if scan_path.exists():
            scan_path.unlink()

    t_load = time.perf_counter()
    conf = RoughnessConfig(
        grid_mm=grid_mm,
        short_cutoff_mm=short_cutoff_mm,
        long_cutoff_mm=long_cutoff_mm,
        gaussian_mesh=gaussian_mesh,
        detect_abnormalities=True,
    )

    is_planar = is_planar_surface(pts)

    if is_planar:
        report(18, f"Calculating surface roughness ({len(pts):,} pts)...")
        res = analyze_pure_python(
            pts,
            voxel_size_mm=grid_mm,
            short_cutoff_mm=short_cutoff_mm,
            long_cutoff_mm=long_cutoff_mm,
            variogram_points=10,
            variogram_span_mm=0.5,
            gaussian_mesh=gaussian_mesh,
            detect_abnormalities=True,
        )
        t_analyze = time.perf_counter()

        report(70, "Aligning surface plane...")
        stride_pts = max(1, int(np.ceil(len(pts) / 250000)))
        raw_f32 = np.ascontiguousarray(pts[::stride_pts], dtype=np.float32)
        # Keep full-resolution extents for reporting, using the engine's exact frame.
        diff = pts - res.plane_centroid_mm
        u = np.dot(diff, res.plane_x_axis)
        v = np.dot(diff, res.plane_y_axis)
        w = np.dot(diff, res.plane_normal)
        coords = np.column_stack((u, v, w))
        plane = PlaneFit(
            centroid=res.plane_centroid_mm,
            normal=res.plane_normal,
            x_axis=res.plane_x_axis,
            y_axis=res.plane_y_axis,
            coords=coords,
        )

        report(82, "Rasterizing height topography...")
        grid_svr_um = res.heatmap_grid_um if (hasattr(res, "heatmap_grid_um") and res.heatmap_grid_um is not None) else compute_heatmap_grid(res.grid_z_mm, grid_mm, radius_mm=5.0)

        report(92, "Formatting surface metrics and report...")
        full_res = RoughnessResult(
            svr_um=res.svr_um,
            sa_um=res.sa_um,
            sq_um=res.sq_um,
            noise_floor_um=res.noise_floor_um,
            svr_raw_um=res.svr_raw_um,
            points=len(pts),
            processed_points=res.processed_points,
            plane=plane,
            grid=res.grid_z_mm,
            grid_pitch_mm=float(grid_mm),
            grid_origin_mm=res.grid_origin_mm,
            variogram_bins_um=res.variogram_bins_um,
            variogram_counts=res.variogram_counts,
            config=conf,
            abnormalities=res.abnormalities,
            svr_clean_um=res.svr_clean_um,
            abnormal_mask=res.abnormal_mask,
        )

        report_str = format_report(full_res)

        valid_s = grid_svr_um[np.isfinite(grid_svr_um)]
        min_s = float(np.percentile(valid_s, 1)) if len(valid_s) > 0 else float(res.svr_um * 0.5)
        max_s = float(np.percentile(valid_s, 99)) if len(valid_s) > 0 else float(res.svr_um * 1.5)

        stride_light = max(1, len(pts) // 4000)
        sample_pts = np.round(pts[::stride_light], 2).tolist()

        pt_svr_bytes = None
        if grid_svr_um is not None and len(raw_f32) > 0:
            orig_x = float(res.grid_origin_mm[0]) if res.grid_origin_mm is not None else 0.0
            orig_y = float(res.grid_origin_mm[1]) if res.grid_origin_mm is not None else 0.0
            pt_svr = interpolate_heatmap_at_points(grid_svr_um, orig_x, orig_y, grid_mm, u[::stride_pts], v[::stride_pts])
            pt_svr = np.nan_to_num(pt_svr, nan=float(res.svr_um))
            pt_svr_bytes = np.ascontiguousarray(pt_svr, dtype=np.float32).tobytes()

        pt_abn_bytes = None
        if hasattr(res, "abnormal_mask") and res.abnormal_mask is not None and len(raw_f32) > 0 and len(u) > 0:
            h_m, w_m = res.abnormal_mask.shape
            orig_x = float(res.grid_origin_mm[0]) if res.grid_origin_mm is not None else 0.0
            orig_y = float(res.grid_origin_mm[1]) if res.grid_origin_mm is not None else 0.0
            u_samp = u[::stride_pts]
            v_samp = v[::stride_pts]
            ix = np.clip(np.round((u_samp - orig_x) / grid_mm).astype(int), 0, w_m - 1)
            iy = np.clip(np.round((v_samp - orig_y) / grid_mm).astype(int), 0, h_m - 1)
            pt_abn = res.abnormal_mask[iy, ix].astype(np.uint8)
            pt_abn_bytes = np.ascontiguousarray(pt_abn).tobytes()

        elev_g = res.elevation_grid_mm if hasattr(res, "elevation_grid_mm") and res.elevation_grid_mm is not None else res.grid_z_mm
        gz = elev_g * 1000.0 if elev_g is not None else None

        _last_binary_payload = {
            "is_3d": False,
            "sample_points": raw_f32.tobytes(),
            "sample_svr": pt_svr_bytes,
            "sample_abnormal": pt_abn_bytes,
            "grid_svr": np.ascontiguousarray(grid_svr_um, dtype=np.float32).tobytes() if grid_svr_um is not None else None,
            "grid_z": np.ascontiguousarray(gz, dtype=np.float32).tobytes() if gz is not None else None,
        }

        grid_abn_mask = res.abnormal_mask.tolist() if (hasattr(res, "abnormal_mask") and res.abnormal_mask is not None) else None

        out = {
            "effective_name": eff_name,
            "is_3d": False,
            "grid_abnormal_mask": grid_abn_mask,
            "sa_um": res.sa_um,
            "sq_um": res.sq_um,
            "svr_um": res.svr_um,
            "min_svr_um": min_s,
            "max_svr_um": max_s,
            "plane_centroid": res.plane_centroid_mm.tolist(),
            "plane_normal": res.plane_normal.tolist(),
            "total_points": len(pts),
            "processed_points": res.processed_points,
            "patch_width_mm": res.grid_width * grid_mm,
            "patch_height_mm": res.grid_height * grid_mm,
            "average_point_spacing_mm": grid_mm,
            "grid_coverage_pct": float(np.count_nonzero(~np.isnan(res.grid_z_mm)) / res.grid_z_mm.size * 100.0),
            "grid_svr": None,
            "grid_z": None,
            "grid_z_pitch_mm": float(grid_mm),
            "sample_points_count": len(raw_f32),
            "sample_points_3d": sample_pts,
            "grid_width": int(res.grid_width),
            "grid_height": int(res.grid_height),
            "origin_x": float(res.grid_origin_mm[0]),
            "origin_y": float(res.grid_origin_mm[1]),
            "pitch_mm": float(grid_mm),
            "var_bins": [round(float(x), 4) for x in res.variogram_bins_um],
            "variogram_bins": [round(float(x), 4) for x in res.variogram_bins_um],
            "variogram_counts": [int(x) for x in res.variogram_counts],
            "comparators": full_res.comparator_equivalents(),
            "report_text": report_str,
            "svr_clean_um": full_res.svr_clean_um,
            "abnormal_area_pct": full_res.abnormal_area_pct,
            "abnormal_area_mm2": full_res.abnormal_area_mm2,
            "abnormal_frequency_per_dm2": full_res.abnormal_frequency_per_dm2,
            "abnormalities": [
                {
                    "id": a.id,
                    "kind": a.kind,
                    "area_mm2": round(a.area_mm2, 2),
                    "diameter_mm": round(a.diameter_mm, 2),
                    "peak_deviation_um": round(a.peak_deviation_um, 1),
                    "centroid_uv_mm": [round(a.centroid_uv_mm[0], 2), round(a.centroid_uv_mm[1], 2)],
                    "point_count": a.point_count,
                }
                for a in (full_res.abnormalities or [])
            ],
            "timings": {
                "decomp_ms": (t_decomp - t0) * 1000.0,
                "load_ms": (t_load - t_decomp) * 1000.0,
                "analyze_ms": (t_analyze - t_load) * 1000.0,
                "total_ms": (time.perf_counter() - t0) * 1000.0,
            }
        }
    else:
        report(15, f"3D scan detected ({len(pts):,} pts): Segmenting faces...")
        decomp_cfg = DecompositionConfig(
            pitch_mm=grid_mm,
            short_cutoff_mm=short_cutoff_mm,
            default_long_cutoff_mm=long_cutoff_mm,
            subsample_target=150000,
            min_patch_area_mm2=25.0,
            min_face_area_mm2=25.0,
            max_faces=24,
            compute_point_metrics=True,
        )
        def on_decomp_progress(stage_name, fraction):
            pct = int(15 + fraction * 65)
            report(pct, f"3D scan: {stage_name}...")

        obj_res = decompose_3d_object(pts, config=conf, decomp_config=decomp_cfg, progress=on_decomp_progress)
        t_analyze = time.perf_counter()

        # Handle gated / non-compliant scans gracefully without throwing IndexError
        if len(obj_res.patches) == 0 or getattr(obj_res, "quality_status", "").startswith("GATED"):
            report_str = obj_res.format_report()
            _last_binary_payload = {
                "is_3d": True,
                "unassigned_points": None,
                "patches": [],
            }
            out = {
                "effective_name": eff_name,
                "is_3d": True,
                "is_gated": True,
                "quality_status": getattr(obj_res, "quality_status", "GATED"),
                "gating_reasons": list(getattr(obj_res, "gating_reasons", [])),
                "patch_count": 0,
                "patches": [],
                "mean_svr_um": 0.0,
                "worst_svr_um": 0.0,
                "best_svr_um": 0.0,
                "coverage_pct": 0.0,
                "part_coverage_pct": 0.0,
                "total_points": obj_res.total_points,
                "assigned_points": 0,
                "unassigned_points": obj_res.total_points,
                "unassigned_points_3d": [],
                "sa_um": 0.0,
                "sq_um": 0.0,
                "svr_um": 0.0,
                "processed_points": 0,
                "report_text": report_str,
                "timings": {
                    "decomp_ms": (t_decomp - t0) * 1000.0,
                    "load_ms": (t_load - t_decomp) * 1000.0,
                    "analyze_ms": (t_analyze - t_load) * 1000.0,
                    "total_ms": (time.perf_counter() - t0) * 1000.0,
                }
            }
            return json.dumps(out)

        num_patches = len(obj_res.patches)
        total_assigned_pts = sum(len(p.points) for p in obj_res.patches)
        global_pt_stride = max(1, total_assigned_pts // 600000)
        patches_data = []
        patch_binaries = []
        for i, p in enumerate(obj_res.patches):
            pct = int(80 + 16 * (i / max(1, num_patches)))
            report(pct, f"Rasterizing topography for {p.name} ({i+1}/{num_patches})...")
            r = p.roughness
            p_pitch = float(getattr(r, "grid_pitch_mm", grid_mm))
            hmap = r.heatmap_grid_um if (hasattr(r, "heatmap_grid_um") and r.heatmap_grid_um is not None) else (compute_heatmap_grid(r.grid, p_pitch, radius_mm=5.0) if r.grid is not None else None)
            coverage_pct = float(np.count_nonzero(~np.isnan(r.grid)) / r.grid.size * 100.0) if (r.grid is not None and r.grid.size > 0) else 0.0
            comparators = r.comparator_equivalents()

            # Sampled points for WebGL 3D view (~600k total across part) and tiny thumbnail array for JSON
            stride_pts = max(global_pt_stride, len(p.points) // 250000)
            sampled_pts = p.points[::stride_pts]
            raw_f32 = np.ascontiguousarray(sampled_pts, dtype=np.float32)
            stride_light = max(1, len(p.points) // 500)
            sample_pts = np.round(p.points[::stride_light], 2).tolist()

            # Compute local Svr for each sampled 3D point
            pt_svr_bytes = None
            if hasattr(p, "point_svr") and p.point_svr is not None and len(p.point_svr) > 0:
                pt_svr = p.point_svr[::stride_pts]
                pt_svr = np.nan_to_num(pt_svr, nan=float(r.svr_um if hasattr(r, "svr_um") else 0.0))
                pt_svr_bytes = np.ascontiguousarray(pt_svr, dtype=np.float32).tobytes()
            elif hmap is not None and r.plane is not None and len(sampled_pts) > 0:
                diff = sampled_pts - r.plane.centroid
                u = np.dot(diff, r.plane.x_axis)
                v = np.dot(diff, r.plane.y_axis)
                orig_x = float(r.grid_origin_mm[0]) if r.grid_origin_mm is not None else 0.0
                orig_y = float(r.grid_origin_mm[1]) if r.grid_origin_mm is not None else 0.0
                pt_svr = interpolate_heatmap_at_points(hmap, orig_x, orig_y, p_pitch, u, v)
                pt_svr = np.nan_to_num(pt_svr, nan=float(r.svr_um if hasattr(r, "svr_um") else 0.0))
                pt_svr_bytes = np.ascontiguousarray(pt_svr, dtype=np.float32).tobytes()

            elev_g = r.elevation_grid if hasattr(r, "elevation_grid") and r.elevation_grid is not None else r.grid
            gz = elev_g * 1000.0 if elev_g is not None else None

            # Invalid/edge points belonging to this face
            inv_pts = p.invalid_points if hasattr(p, "invalid_points") and p.invalid_points is not None else np.zeros((0, 3))
            inv_local_pts = []
            inv_pts_bytes = None
            if len(inv_pts) > 0:
                stride_inv = max(1, len(inv_pts) // 100000)
                raw_inv_f32 = np.ascontiguousarray(inv_pts[::stride_inv], dtype=np.float32)
                inv_pts_bytes = raw_inv_f32.tobytes()
                inv_sample_pts = np.round(inv_pts[::max(1, len(inv_pts) // 500)], 2).tolist()
                if r.plane is not None:
                    inv_local_src = inv_pts[::max(1, len(inv_pts) // 5000)]
                    diff_inv = inv_local_src - r.plane.centroid
                    u_inv = np.dot(diff_inv, r.plane.x_axis)
                    v_inv = np.dot(diff_inv, r.plane.y_axis)
                    z_inv = np.dot(diff_inv, r.plane.normal)
                    inv_local_pts = np.round(np.column_stack((u_inv, v_inv, z_inv)), 3).tolist()
            else:
                inv_sample_pts = []

            pt_abn_bytes = None
            mask = getattr(r, "abnormal_mask", None)
            if mask is not None and r.plane is not None and len(sampled_pts) > 0:
                h_m, w_m = mask.shape
                orig_x = float(r.grid_origin_mm[0]) if r.grid_origin_mm is not None else 0.0
                orig_y = float(r.grid_origin_mm[1]) if r.grid_origin_mm is not None else 0.0
                diff = sampled_pts - r.plane.centroid
                u = np.dot(diff, r.plane.x_axis)
                v = np.dot(diff, r.plane.y_axis)
                ix = np.clip(np.round((u - orig_x) / p_pitch).astype(int), 0, w_m - 1)
                iy = np.clip(np.round((v - orig_y) / p_pitch).astype(int), 0, h_m - 1)
                pt_abn = mask[iy, ix].astype(np.uint8)
                pt_abn_bytes = np.ascontiguousarray(pt_abn).tobytes()

            patch_binaries.append({
                "sample_points": raw_f32.tobytes(),
                "sample_svr": pt_svr_bytes,
                "sample_abnormal": pt_abn_bytes,
                "invalid_points": inv_pts_bytes,
                "grid_svr": np.ascontiguousarray(hmap, dtype=np.float32).tobytes() if hmap is not None else None,
                "grid_z": np.ascontiguousarray(gz, dtype=np.float32).tobytes() if gz is not None else None,
            })

            patches_data.append({
                "patch_id": p.patch_id,
                "name": p.name,
                "patch_type": getattr(p, "patch_type", "planar"),
                "mean_radius_mm": round(float(p.mean_radius_mm), 1) if (hasattr(p, "mean_radius_mm") and np.isfinite(p.mean_radius_mm)) else None,
                "inradius_mm": round(float(p.inradius_mm), 2) if hasattr(p, "inradius_mm") else None,
                "coverage_pct": round(float(p.coverage_pct), 1) if hasattr(p, "coverage_pct") else round(coverage_pct, 1),
                "quality_status": getattr(p, "quality_status", "PASS_COMPLIANT"),
                "grid_abnormal_mask": mask.tolist() if mask is not None else None,
                "normal": [round(float(x), 4) for x in p.normal],
                "centroid": [round(float(x), 2) for x in p.centroid],
                "area_mm2": round(float(p.area_mm2), 1),
                "dims_mm": [round(float(x), 1) for x in p.dims_mm],
                "point_count": int(p.point_count),
                "invalid_points_count": int(len(inv_pts)),
                "is_astm_compliant": bool(p.is_astm_compliant),
                "sa_um": r.sa_um,
                "sq_um": r.sq_um,
                "svr_um": r.svr_um,
                "processed_points": r.processed_points,
                "grid_coverage_pct": round(coverage_pct, 1),
                "grid_svr": None,
                "grid_z": None,
                "grid_z_pitch_mm": p_pitch,
                "sample_points_count": len(raw_f32),
                "sample_points_3d": sample_pts,
                "invalid_points_3d": inv_sample_pts,
                "invalid_points_local": inv_local_pts,
                "grid_width": int(r.grid.shape[1]) if r.grid is not None else 0,
                "grid_height": int(r.grid.shape[0]) if r.grid is not None else 0,
                "origin_x": float(r.grid_origin_mm[0]) if r.grid_origin_mm is not None else 0.0,
                "origin_y": float(r.grid_origin_mm[1]) if r.grid_origin_mm is not None else 0.0,
                "pitch_mm": p_pitch,
                "var_bins": [round(float(x), 4) for x in r.variogram_bins_um] if r.variogram_bins_um is not None else [],
                "variogram_bins": [round(float(x), 4) for x in r.variogram_bins_um] if r.variogram_bins_um is not None else [],
                "variogram_counts": [int(x) for x in r.variogram_counts] if r.variogram_counts is not None else [],
                "comparators": comparators,
                "svr_clean_um": r.svr_clean_um if hasattr(r, "svr_clean_um") else None,
                "abnormal_area_pct": r.abnormal_area_pct if hasattr(r, "abnormal_area_pct") else 0.0,
                "abnormal_area_mm2": r.abnormal_area_mm2 if hasattr(r, "abnormal_area_mm2") else 0.0,
                "abnormal_frequency_per_dm2": r.abnormal_frequency_per_dm2 if hasattr(r, "abnormal_frequency_per_dm2") else 0.0,
                "abnormalities": [
                    {
                        "id": a.id,
                        "kind": a.kind,
                        "area_mm2": round(a.area_mm2, 2),
                        "diameter_mm": round(a.diameter_mm, 2),
                        "peak_deviation_um": round(a.peak_deviation_um, 1),
                        "centroid_uv_mm": [round(a.centroid_uv_mm[0], 2), round(a.centroid_uv_mm[1], 2)],
                        "point_count": a.point_count,
                    }
                    for a in (getattr(r, "abnormalities", None) or [])
                ],
            })

        dominant_data = patches_data[0]
        report_str = obj_res.format_report()

        unassigned_pts = obj_res.unassigned_points_arr if (hasattr(obj_res, "unassigned_points_arr") and obj_res.unassigned_points_arr is not None) else None
        unassigned_pts_bytes = None
        if unassigned_pts is not None and len(unassigned_pts) > 0:
            stride_u = max(1, len(unassigned_pts) // 200000)
            raw_u_f32 = np.ascontiguousarray(unassigned_pts[::stride_u], dtype=np.float32)
            unassigned_pts_bytes = raw_u_f32.tobytes()
            stride_light_u = max(1, len(unassigned_pts) // 1000)
            unassigned_sample_pts = np.round(unassigned_pts[::stride_light_u], 2).tolist()
        else:
            unassigned_sample_pts = []

        _last_binary_payload = {
            "is_3d": True,
            "unassigned_points": unassigned_pts_bytes,
            "patches": patch_binaries,
        }

        out = {
            "effective_name": eff_name,
            "is_3d": True,
            "is_gated": False,
            "quality_status": getattr(obj_res, "quality_status", "PASS_COMPLIANT"),
            "gating_reasons": list(getattr(obj_res, "gating_reasons", [])),
            "area_weighted_svr_um": getattr(obj_res, "area_weighted_svr_um", obj_res.mean_svr_um),
            "part_coverage_pct": getattr(obj_res, "part_coverage_pct", obj_res.coverage_pct),
            "patch_count": obj_res.patch_count,
            "mean_svr_um": obj_res.mean_svr_um,
            "worst_svr_um": obj_res.worst_svr_um,
            "best_svr_um": obj_res.best_svr_um,
            "coverage_pct": getattr(obj_res, "part_coverage_pct", obj_res.coverage_pct),
            "total_points": obj_res.total_points,
            "assigned_points": obj_res.assigned_points,
            "unassigned_points": obj_res.unassigned_points,
            "unassigned_points_3d": unassigned_sample_pts,
            "patches": patches_data,
            "sa_um": dominant_data["sa_um"],
            "sq_um": dominant_data["sq_um"],
            "svr_um": dominant_data["svr_um"],
            "processed_points": dominant_data["processed_points"],
            "patch_width_mm": dominant_data["dims_mm"][0],
            "patch_height_mm": dominant_data["dims_mm"][1],
            "average_point_spacing_mm": grid_mm,
            "grid_coverage_pct": dominant_data["grid_coverage_pct"],
            "grid_svr": dominant_data["grid_svr"],
            "grid_z": dominant_data["grid_z"],
            "grid_z_pitch_mm": dominant_data["grid_z_pitch_mm"],
            "grid_abnormal_mask": dominant_data.get("grid_abnormal_mask"),
            "sample_points_3d": dominant_data["sample_points_3d"],
            "grid_width": dominant_data["grid_width"],
            "grid_height": dominant_data["grid_height"],
            "origin_x": dominant_data["origin_x"],
            "origin_y": dominant_data["origin_y"],
            "pitch_mm": float(grid_mm),
            "var_bins": dominant_data["var_bins"],
            "variogram_bins": dominant_data["variogram_bins"],
            "variogram_counts": dominant_data["variogram_counts"],
            "comparators": dominant_data["comparators"],
            "report_text": report_str,
            "timings": {
                "decomp_ms": (t_decomp - t0) * 1000.0,
                "load_ms": (t_load - t_decomp) * 1000.0,
                "analyze_ms": (t_analyze - t_load) * 1000.0,
                "total_ms": (time.perf_counter() - t0) * 1000.0,
            }
        }
    report(97, "Finalizing report...")
    return json.dumps(out)

def run_analysis_payload(file_path_str, file_name, grid_mm, short_cutoff_mm, long_cutoff_mm, gaussian_mesh):
    try:
        return _run_analysis_payload_impl(file_path_str, file_name, grid_mm, short_cutoff_mm, long_cutoff_mm, gaussian_mesh)
    except (ValueError, RuntimeError) as exc:
        msg = str(exc)
        sugg = getattr(exc, "suggested_pitch", None)
        if sugg is None:
            import re
            m = re.search(r"--grid-mm\s+([0-9]+(?:\.[0-9]+)?)", msg)
            if m:
                try:
                    sugg = float(m.group(1))
                except ValueError:
                    pass
        return json.dumps({
            "error": msg,
            "error_type": type(exc).__name__,
            "suggested_pitch": sugg,
            "is_density_sparsity": bool(sugg is not None or "contiguous surface area" in msg or "point spacing" in msg or "coarser than" in msg)
        })
    except Exception as exc:
        return json.dumps({
            "error": str(exc),
            "error_type": type(exc).__name__,
            "suggested_pitch": None,
            "is_density_sparsity": False
        })
`)

    pyodideReady = true
    postMessage({ type: 'ready', mode: isLocal ? 'local' : 'bundled' })
    return pyodide
  } catch (err) {
    pyodideInitPromise = null
    postMessage({ type: 'error', error: err.message || err.toString() })
    throw err
  }
  })()

  return pyodideInitPromise
}

function toTransferableTypedArray (raw, transferList, TypedArrayCtor, byteAlign = 1) {
  if (!raw) return null
  let u8 = raw
  if (typeof raw.toJs === 'function') {
    try { u8 = raw.toJs() } catch (e) { u8 = raw }
  }
  let bytesView = null
  if (u8 instanceof Uint8Array) {
    bytesView = u8
  } else if (u8 && u8.buffer && typeof u8.byteLength === 'number') {
    bytesView = new Uint8Array(u8.buffer, u8.byteOffset || 0, u8.byteLength)
  } else if (u8 instanceof ArrayBuffer) {
    bytesView = new Uint8Array(u8)
  } else if (typeof raw.getBuffer === 'function') {
    try {
      const buf = raw.getBuffer()
      bytesView = new Uint8Array(buf.data.buffer, buf.data.byteOffset, buf.data.byteLength)
      buf.release()
    } catch (e) {}
  }

  if (!bytesView || bytesView.byteLength === 0 || (byteAlign > 1 && bytesView.byteLength % byteAlign !== 0)) {
    return null
  }
  const ab = bytesView.buffer.slice(bytesView.byteOffset, bytesView.byteOffset + bytesView.byteLength)
  if (transferList && ab && !transferList.includes(ab)) {
    transferList.push(ab)
  }
  return new TypedArrayCtor(ab)
}

function toTransferableFloat32 (raw, transferList) {
  return toTransferableTypedArray(raw, transferList, Float32Array, 4)
}

function toTransferableUint8 (raw, transferList) {
  return toTransferableTypedArray(raw, transferList, Uint8Array, 1)
}

let currentWorkerJobId = 0

self.onmessage = async function (e) {
  const { type, payload } = e.data
  if (type === 'init') {
    if (!pyodideReady) await initPyodide()
    else postMessage({ type: 'ready' })
  } else if (type === 'analyze') {
    const thisJobId = ++currentWorkerJobId
    const analysisId = payload ? payload.analysisId : null
    try {
      if (!pyodideReady) {
        await initPyodide()
      }
      if (thisJobId !== currentWorkerJobId) {
        return
      }

      postMessage({ type: 'analysis_start', analysisId: analysisId })

      const {
        fileData,
        fileName,
        grid_mm,
        short_cutoff_mm,
        long_cutoff_mm,
        gaussian_mesh
      } = payload

      const ext = fileName.includes('.') ? '.' + fileName.split('.').pop() : ''
      const uint8 = new Uint8Array(fileData)
      const filePath = '/home/pyodide/input_scan' + ext
      pyodide.FS.writeFile(filePath, uint8)

      pyodide.globals.set('_file_path', filePath)
      pyodide.globals.set('_file_name', fileName)
      pyodide.globals.set('_grid_mm', grid_mm)
      pyodide.globals.set('_short_cutoff_mm', short_cutoff_mm)
      pyodide.globals.set('_long_cutoff_mm', long_cutoff_mm)
      pyodide.globals.set('_gaussian_mesh', gaussian_mesh)

      const jsonStr = pyodide.runPython(`
run_analysis_payload(_file_path, _file_name, _grid_mm, _short_cutoff_mm, _long_cutoff_mm, _gaussian_mesh)
`)
      if (thisJobId !== currentWorkerJobId) {
        return
      }
      const result = JSON.parse(jsonStr)
      if (result.error) {
        postMessage({
          type: 'error',
          error: result.error,
          errorType: result.error_type,
          suggestedPitch: result.suggested_pitch,
          isDensitySparsity: result.is_density_sparsity,
          analysisId: analysisId
        })
        return
      }

      const transferList = []
      let binPayload = null
      const pyBinProxy = pyodide.globals.get('_last_binary_payload')
      if (pyBinProxy) {
        try {
          binPayload = pyBinProxy.toJs({ dict_converter: Object.fromEntries })
        } catch (err) {
          console.warn('Failed to convert _last_binary_payload to JS:', err)
        }
      }

      if (binPayload) {
        const is3D = binPayload.is_3d || result.is_3d
        if (is3D && result.patches && Array.isArray(result.patches)) {
          const binPatches = binPayload.patches || []
          result.patches.forEach((p, idx) => {
            const bp = binPatches[idx]
            if (bp) {
              if (bp.sample_points) {
                p.sample_points = toTransferableFloat32(bp.sample_points, transferList)
              }
              if (bp.sample_svr) {
                p.sample_svr = toTransferableFloat32(bp.sample_svr, transferList)
              }
              if (bp.sample_abnormal) {
                p.sample_abnormal = toTransferableUint8(bp.sample_abnormal, transferList)
              }
              if (bp.invalid_points) {
                p.invalid_points = toTransferableFloat32(bp.invalid_points, transferList)
              }
              if (bp.grid_svr) {
                p.grid_svr_f32 = toTransferableFloat32(bp.grid_svr, transferList)
              }
              if (bp.grid_z) {
                p.grid_z_f32 = toTransferableFloat32(bp.grid_z, transferList)
              }
            }
          })
          if (binPayload.unassigned_points) {
            result.unassigned_points_f32 = toTransferableFloat32(binPayload.unassigned_points, transferList)
          }
          if (result.patches && result.patches[0]) {
            result.grid_svr_f32 = result.patches[0].grid_svr_f32
            result.grid_z_f32 = result.patches[0].grid_z_f32
          }
        } else {
          if (binPayload.sample_points) {
            result.sample_points = toTransferableFloat32(binPayload.sample_points, transferList)
          }
          if (binPayload.sample_svr) {
            result.sample_svr = toTransferableFloat32(binPayload.sample_svr, transferList)
          }
          if (binPayload.sample_abnormal) {
            result.sample_abnormal = toTransferableUint8(binPayload.sample_abnormal, transferList)
          }
          if (binPayload.grid_svr) {
            result.grid_svr_f32 = toTransferableFloat32(binPayload.grid_svr, transferList)
          }
          if (binPayload.grid_z) {
            result.grid_z_f32 = toTransferableFloat32(binPayload.grid_z, transferList)
          }
        }
      }

      if (pyBinProxy && typeof pyBinProxy.destroy === 'function') {
        try { pyBinProxy.destroy() } catch (e) {}
      }
      pyodide.runPython('_last_binary_payload = None')

      postMessage({ type: 'result', data: result, analysisId: analysisId }, transferList)
    } catch (err) {
      if (thisJobId === currentWorkerJobId) {
        let cleanErr = err.message || err.toString()
        if (cleanErr.includes('Traceback (most recent call last):')) {
          const lines = cleanErr.trim().split('\n')
          const lastLine = lines[lines.length - 1].trim()
          if (lastLine) {
            cleanErr = lastLine.replace(/^[A-Za-z0-9_]+Error:\s*/, '')
          }
        }
        let sugg = null
        const m = cleanErr.match(/--grid-mm\s+([0-9]+(?:\.[0-9]+)?)/)
        if (m) {
          try { sugg = parseFloat(m[1]) } catch (_) {}
        }
        const isDensity = cleanErr.includes('contiguous surface area') || cleanErr.includes('point spacing') || cleanErr.includes('coarser than')
        postMessage({
          type: 'error',
          error: cleanErr,
          suggestedPitch: sugg,
          isDensitySparsity: isDensity,
          analysisId: analysisId
        })
      }
    }
  }
}

initPyodide()
