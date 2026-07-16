import { useEffect, useMemo, useState } from "react";
import { MapContainer, TileLayer, Marker, Popup, Tooltip, GeoJSON, LayersControl, useMap } from "react-leaflet";
import MarkerClusterGroup from "react-leaflet-cluster";
import L from "leaflet";
import { api, fmt } from "../lib/api.js";
import FilterBar from "../components/FilterBar.jsx";
import { useFilters } from "../lib/FilterContext.jsx";
import HeatmapLayer from "../components/HeatmapLayer.jsx";
import LocationDetailPanel from "../components/LocationDetailPanel.jsx";
import { boundsOfFeatureCollection, findDistrictFeature, boundsOfGeometry } from "../lib/geo.js";
import { Info, Flame, MapPin } from "lucide-react";

const { BaseLayer, Overlay } = LayersControl;

// Padding (in degrees) added around Pahang's true boundary before it's used
// as the map's maxBounds — enough slack that panning near the state edge
// doesn't feel clipped, but not enough to casually drift into Selangor/Perak/
// Kelantan/Terengganu/Johor while still filtering for "Semua Daerah".
const SEMPADAN_PADDING = 0.35;

const KATEGORI_WARNA = {
  "Paip Bocor": "#0B5FA5",
  "Terputus Bekalan": "#C0473E",
  "Paip Pecah": "#C98A2B",
  "Tekanan Rendah": "#4FB6D6",
  "Lain-Lain": "#A8B6C3",
};

// Re-centres/zooms the map whenever the district filter changes: flies to
// the selected district's real polygon bounds, or back out to all of Pahang
// when the filter is cleared. This is what makes picking "Bentong" in the
// filter bar actually take you to Bentong instead of leaving the viewport
// wherever it happened to be.
function FokusDaerah({ daerah, sempadan, pahangBounds }) {
  const map = useMap();

  useEffect(() => {
    if (!sempadan) return;
    if (daerah && daerah !== "Semua") {
      const feature = findDistrictFeature(sempadan, daerah);
      if (feature) {
        map.flyToBounds(boundsOfGeometry(feature.geometry), { padding: [32, 32], maxZoom: 12, duration: 0.9 });
        return;
      }
    }
    if (pahangBounds) {
      map.flyToBounds(pahangBounds, { padding: [16, 16], duration: 0.9 });
    }
  }, [daerah, sempadan, pahangBounds, map]);

  return null;
}

// Bubble size/colour scale — bigger + redder as complaint count at that named
// location grows, so density is readable at a glance. Same visual language
// as before, just driven by a place's real complaint count instead of a grid
// cell's.
function lokasiGaya(jumlah) {
  const radius = Math.min(7 + Math.log2(jumlah + 1) * 3.4, 22);
  let warna = "#4FB6D6";
  if (jumlah >= 200) warna = "#C0473E";
  else if (jumlah >= 50) warna = "#C98A2B";
  else if (jumlah >= 10) warna = "#0B5FA5";
  return { radius, warna };
}

const lokasiIconCache = {};
function lokasiIcon(jumlah) {
  const { radius, warna } = lokasiGaya(jumlah);
  const d = radius * 2;
  const kunci = `${jumlah >= 200 ? "b" : jumlah >= 50 ? "c" : jumlah >= 10 ? "d" : "e"}-${Math.round(radius)}`;
  if (!lokasiIconCache[kunci]) {
    const label = jumlah >= 1000 ? `${(jumlah / 1000).toFixed(1)}k` : jumlah;
    lokasiIconCache[kunci] = L.divIcon({
      className: "",
      html: `<div style="display:flex;align-items:center;justify-content:center;width:${d}px;height:${d}px;border-radius:50%;background:${warna};border:2px solid white;box-shadow:0 1px 4px rgba(0,0,0,0.35);color:white;font-weight:700;font-size:${Math.max(10, Math.min(13, radius * 0.62))}px;font-family:inherit">${label}</div>`,
      iconSize: [d, d],
      iconAnchor: [d / 2, d / 2],
      popupAnchor: [0, -d / 2],
    });
  }
  return lokasiIconCache[kunci];
}

// Bubble size/colour scale for the DAERAH-level overview (only ever 11
// bubbles — one per Pahang district — so this uses a much bigger, calmer
// scale than lokasiGaya, and colours by rank within the current 11 rather
// than absolute thresholds, since "high" for a district total (tens of
// thousands) means something completely different from "high" for one
// named location.
function daerahGaya(jumlah, maks) {
  const nisbah = maks > 0 ? jumlah / maks : 0;
  const radius = 20 + nisbah * 26; // 20 - 46px
  let warna = "#4FB6D6";
  if (nisbah >= 0.66) warna = "#C0473E";
  else if (nisbah >= 0.33) warna = "#C98A2B";
  else if (nisbah >= 0.12) warna = "#0B5FA5";
  return { radius, warna };
}

const daerahIconCache = {};
function daerahIcon(jumlah, maks) {
  const { radius, warna } = daerahGaya(jumlah, maks);
  const d = Math.round(radius * 2);
  const kunci = `${d}`;
  const cacheKunci = `${kunci}-${warna}`;
  if (!daerahIconCache[cacheKunci]) {
    const label = jumlah >= 1000 ? `${(jumlah / 1000).toFixed(1)}k` : jumlah;
    daerahIconCache[cacheKunci] = L.divIcon({
      className: "",
      html: `<div style="display:flex;align-items:center;justify-content:center;width:${d}px;height:${d}px;border-radius:50%;background:${warna};border:3px solid white;box-shadow:0 2px 8px rgba(0,0,0,0.4);color:white;font-weight:700;font-size:${Math.max(12, Math.min(16, radius * 0.4))}px;font-family:inherit;cursor:pointer">${label}</div>`,
      iconSize: [d, d],
      iconAnchor: [d / 2, d / 2],
      popupAnchor: [0, -d / 2],
    });
  }
  return daerahIconCache[cacheKunci];
}

// Overview layer: one bubble per daerah (11 total for Pahang). Clicking a
// bubble drills down — the parent swaps the map into the location-level
// layer for that district (see onPilihDaerah / GisMap's `mode` handling).
function DaerahLayer({ points, onPilihDaerah }) {
  const maks = points.reduce((m, p) => Math.max(m, p.jumlah), 0);
  return (
    <>
      {points.map((p) => (
        <Marker
          key={`d-${p.daerah}`}
          position={[p.lat, p.lng]}
          icon={daerahIcon(p.jumlah, maks)}
          eventHandlers={{ click: () => onPilihDaerah(p.daerah) }}
        >
          <Tooltip direction="top" offset={[0, -daerahGaya(p.jumlah, maks).radius]}>
            <span className="text-[12.5px]">
              <b>{p.daerah}</b> · {fmt.format(p.jumlah)} aduan · {fmt.format(p.bil_lokasi)} lokasi
            </span>
          </Tooltip>
          <Popup minWidth={220}>
            <div className="text-[12.5px] leading-relaxed space-y-1">
              <p className="font-bold text-paip-900 text-[13px]">{p.daerah}</p>
              <p><b>Jumlah Aduan:</b> {fmt.format(p.jumlah)}</p>
              <p><b>Bilangan Lokasi:</b> {fmt.format(p.bil_lokasi)}</p>
              <p><b>Kategori Utama:</b> {p.kategori_utama}</p>
              <p className="text-ink-500">Aduan terkini: {p.tarikh_terkini}</p>
              <button
                className="mt-1.5 text-paip-800 font-semibold underline underline-offset-2"
                onClick={() => onPilihDaerah(p.daerah)}
              >
                Klik untuk lihat lokasi &rarr;
              </button>
            </div>
          </Popup>
        </Marker>
      ))}
    </>
  );
}

// Icon for a CLUSTER of nearby location markers (react-leaflet-cluster). Sums
// the real `jumlah` (complaint count) of every location folded into the
// cluster — not just how many location-pins got grouped — so a cluster
// bubble still answers "berapa aduan kat sini" the same way a single
// location bubble does; see the `jumlahAduan` stashed on each Marker's
// leaflet instance via its `ref` below.
function klusterLokasiIcon(cluster) {
  const markers = cluster.getAllChildMarkers();
  const jumlah = markers.reduce((s, m) => s + (m.options.jumlahAduan || 0), 0);
  const bilLokasi = markers.length;
  const radius = Math.min(14 + Math.log2(jumlah + 1) * 3.6, 30);
  const d = Math.round(radius * 2);
  let warna = "#4FB6D6";
  if (jumlah >= 1000) warna = "#C0473E";
  else if (jumlah >= 300) warna = "#C98A2B";
  else if (jumlah >= 50) warna = "#0B5FA5";
  const label = jumlah >= 1000 ? `${(jumlah / 1000).toFixed(1)}k` : jumlah;
  return L.divIcon({
    className: "",
    html: `<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;width:${d}px;height:${d}px;border-radius:50%;background:${warna};border:3px solid white;box-shadow:0 2px 8px rgba(0,0,0,0.4);color:white;font-weight:700;font-family:inherit;line-height:1.05"><span style="font-size:${Math.max(11, Math.min(15, radius * 0.42))}px">${label}</span><span style="font-size:9px;font-weight:600;opacity:0.9">${bilLokasi} lokasi</span></div>`,
    iconSize: [d, d],
    iconAnchor: [d / 2, d / 2],
  });
}

// Renders one marker per NAMED LOCATION (Kampung/Taman/Felda/... — see
// extract_lokasi_utama on the backend), not one per grid cell and never one
// per raw complaint row. A place with 628 complaints is always exactly one
// marker no matter how far the user zooms in — this is what keeps the map
// usable instead of eventually dissolving into individual pins the way a
// pure grid/viewport clustering approach still would at max zoom.
//
// Nearby locations (e.g. Tringkap and Kampung Raja, ~6km apart but visually
// on top of each other at district-overview zoom) are folded into a single
// cluster bubble by react-leaflet-cluster instead of being drawn as
// separately-clickable circles that overlap on screen — that overlap was
// exactly what made a "175" bubble look like it belonged to a "56" popup.
// Clusters split apart into their real individual markers as the user zooms
// in (or clicks the cluster), same as the daerah -> lokasi drill-down above.
function LokasiLayer({ points, filters, onPilihLokasi }) {
  const [butiran, setButiran] = useState({}); // key -> /api/peta-lokasi-butiran response
  const [memuatkan, setMemuatkan] = useState({});

  function kunciLokasi(p) {
    return `${p.daerah}__${p.lokasi_utama}`;
  }

  function muatButiran(p) {
    const kunci = kunciLokasi(p);
    if (butiran[kunci] || memuatkan[kunci]) return;
    setMemuatkan((s) => ({ ...s, [kunci]: true }));
    api
      .get("/api/peta-lokasi-butiran", {
        params: { ...filters, daerah: p.daerah, lokasi_utama: p.lokasi_utama },
      })
      .then((r) => {
        setButiran((s) => ({ ...s, [kunci]: r.data }));
        setMemuatkan((s) => ({ ...s, [kunci]: false }));
      })
      .catch(() => setMemuatkan((s) => ({ ...s, [kunci]: false })));
  }

  return (
    <MarkerClusterGroup
      chunkedLoading
      maxClusterRadius={55}
      spiderfyOnMaxZoom
      showCoverageOnHover={false}
      iconCreateFunction={klusterLokasiIcon}
    >
      {points.map((p, i) => (
        <Marker
          key={`l-${i}-${p.daerah}-${p.lokasi_utama}`}
          position={[p.lat, p.lng]}
          icon={lokasiIcon(p.jumlah)}
          ref={(markerRef) => {
            if (markerRef) markerRef.options.jumlahAduan = p.jumlah;
          }}
          eventHandlers={{ click: () => muatButiran(p) }}
        >
          <Tooltip direction="top" offset={[0, -lokasiGaya(p.jumlah).radius]}>
            <span className="text-[12px]">
              <b>{p.lokasi_paparan}</b> · {p.daerah} · {fmt.format(p.jumlah)} aduan
            </span>
          </Tooltip>
          <Popup minWidth={240}>
            <div className="text-[12.5px] leading-relaxed space-y-1">
              <p className="font-bold text-paip-900 text-[13px]">{p.lokasi_paparan}</p>
              <p><b>Daerah:</b> {p.daerah}</p>
              <p><b>Jumlah Aduan:</b> {fmt.format(p.jumlah)}</p>

              {(() => {
                const kunci = kunciLokasi(p);
                const b = butiran[kunci];
                if (memuatkan[kunci]) return <p className="text-ink-500">Memuatkan butiran...</p>;
                if (!b) return <p className="text-ink-500">Klik penanda untuk lihat pecahan kategori.</p>;
                return (
                  <div className="space-y-1.5 pt-1 border-t border-paip-100">
                    <p className="font-semibold text-paip-900">Kategori:</p>
                    {b.kategori.map((row) => (
                      <p key={row.kategori}>
                        {row.kategori} : {fmt.format(row.jumlah)}
                      </p>
                    ))}
                    <p className="text-ink-500">
                      {fmt.format(b.bil_alamat)} alamat unik · Aduan terkini: {b.tarikh_terkini}
                    </p>
                  </div>
                );
              })()}

              <button
                className="mt-1.5 text-paip-800 font-semibold underline underline-offset-2"
                onClick={() => onPilihLokasi({ lokasiUtama: p.lokasi_utama, daerah: p.daerah })}
              >
                Klik untuk lihat semua aduan &rarr;
              </button>
            </div>
          </Popup>
        </Marker>
      ))}
    </MarkerClusterGroup>
  );
}

export default function GisMap() {
  const [heatPoints, setHeatPoints] = useState([]);
  const [heatMeta, setHeatMeta] = useState({ jumlah_penuh: 0, jumlah_dipaparkan: 0 });
  const [lokasiPoints, setLokasiPoints] = useState([]);
  const [lokasiMeta, setLokasiMeta] = useState({ jumlah_aduan_penuh: 0, jumlah_lokasi_penuh: 0, jumlah_lokasi_dipaparkan: 0 });
  const [daerahPoints, setDaerahPoints] = useState([]);
  const [daerahMeta, setDaerahMeta] = useState({ jumlah_aduan_penuh: 0, jumlah_daerah: 0 });
  const [daerahList, setDaerahList] = useState([]);
  const [kategoriList, setKategoriList] = useState([]);
  const [jenisAduanList, setJenisAduanList] = useState([]);
  const [sempadan, setSempadan] = useState(null); // Pahang district boundaries (GeoJSON)
  const { filters, setFilters } = useFilters();
  const [debouncedFilters, setDebouncedFilters] = useState({});
  const [mode, setMode] = useState("heatmap"); // "heatmap" | "penanda"
  const [loading, setLoading] = useState(true);
  const [lokasiDipilih, setLokasiDipilih] = useState(null); // { lokasiUtama, daerah }

  useEffect(() => {
    api.get("/api/daerah-senarai").then((r) => setDaerahList(r.data));
    api.get("/api/kategori-senarai").then((r) => setKategoriList(r.data));
    api.get("/api/jenis-aduan-senarai").then((r) => setJenisAduanList(r.data));
    api.get("/api/sempadan-daerah").then((r) => setSempadan(r.data));
  }, []);

  // Debounce filter changes so typing/searching doesn't fire a request per keystroke
  useEffect(() => {
    const t = setTimeout(() => setDebouncedFilters(filters), 400);
    return () => clearTimeout(t);
  }, [filters]);

  // Heatmap: only fetched while that mode is active — a capped, coordinate-only
  // sample (see /api/peta-heatmap), which keeps the density picture accurate
  // without shipping all 170k+ rows to the browser.
  useEffect(() => {
    if (mode !== "heatmap") return;
    setLoading(true);
    api.get("/api/peta-heatmap", { params: debouncedFilters }).then((r) => {
      setHeatPoints(r.data.data);
      setHeatMeta({ jumlah_penuh: r.data.jumlah_penuh, jumlah_dipaparkan: r.data.jumlah_dipaparkan });
      setLoading(false);
    });
  }, [debouncedFilters, mode]);

  const daerahDipilih = filters.daerah && filters.daerah !== "Semua" ? filters.daerah : null;
  const daerahDipilihDebounced =
    debouncedFilters.daerah && debouncedFilters.daerah !== "Semua" ? debouncedFilters.daerah : null;

  // Marker mode, overview level: one bubble per daerah (see /api/peta-daerah)
  // — this is what shows first, before any district has been picked.
  useEffect(() => {
    if (mode !== "penanda" || daerahDipilihDebounced) return;
    setLoading(true);
    api.get("/api/peta-daerah", { params: debouncedFilters }).then((r) => {
      setDaerahPoints(r.data.data);
      setDaerahMeta({ jumlah_aduan_penuh: r.data.jumlah_aduan_penuh, jumlah_daerah: r.data.jumlah_daerah });
      setLoading(false);
    });
  }, [debouncedFilters, mode, daerahDipilihDebounced]);

  // Marker mode, drill-down level: named-location aggregation within ONE
  // daerah (see /api/peta-lokasi), fetched only after a bubble from the
  // overview above has been clicked (or the daerah filter picked directly).
  // Scoped to a single district, this stays well under a few hundred
  // markers even for the busiest daerah — nowhere near the ~4,400
  // statewide-at-once pile that used to overlap into unreadable blobs.
  useEffect(() => {
    if (mode !== "penanda" || !daerahDipilihDebounced) return;
    setLoading(true);
    api.get("/api/peta-lokasi", { params: debouncedFilters }).then((r) => {
      setLokasiPoints(r.data.data);
      setLokasiMeta({
        jumlah_aduan_penuh: r.data.jumlah_aduan_penuh,
        jumlah_lokasi_penuh: r.data.jumlah_lokasi_penuh,
        jumlah_lokasi_dipaparkan: r.data.jumlah_lokasi_dipaparkan,
      });
      setLoading(false);
    });
  }, [debouncedFilters, mode, daerahDipilihDebounced]);

  const center = useMemo(() => [3.6, 102.7], []); // Pahang centroid, roughly

  const pahangBounds = useMemo(
    () => (sempadan ? boundsOfFeatureCollection(sempadan) : null),
    [sempadan]
  );
  const maxBounds = useMemo(() => {
    if (!pahangBounds) return null;
    const [[s, w], [n, e]] = pahangBounds;
    return [
      [s - SEMPADAN_PADDING, w - SEMPADAN_PADDING],
      [n + SEMPADAN_PADDING, e + SEMPADAN_PADDING],
    ];
  }, [pahangBounds]);

  // Selected district's outline is highlighted; the rest stay a thin, quiet
  // grey so the boundary layer reads as context, not clutter.
  const gayaSempadan = (feature) => {
    const dipilih = filters.daerah && filters.daerah !== "Semua" && feature.properties.DISTRICT === filters.daerah;
    return {
      color: dipilih ? "#0B5FA5" : "#8C98A6",
      weight: dipilih ? 3 : 1.2,
      fillColor: dipilih ? "#0B5FA5" : "transparent",
      fillOpacity: dipilih ? 0.06 : 0,
      dashArray: dipilih ? null : "3 4",
    };
  };

  const lokasiTerpotong = lokasiMeta.jumlah_lokasi_dipaparkan < lokasiMeta.jumlah_lokasi_penuh;

  return (
    <div className="space-y-4">
      <FilterBar
        daerahList={daerahList}
        kategoriList={kategoriList}
        jenisAduanList={jenisAduanList}
        value={filters}
        onChange={setFilters}
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-[12.5px] text-ink-500">
          <Info size={14} />
          {mode === "heatmap" &&
            `Heatmap: memaparkan ${fmt.format(heatMeta.jumlah_dipaparkan)} daripada ${fmt.format(heatMeta.jumlah_penuh)} jumlah titik aduan${loading ? " · memuatkan..." : ""}.`}
          {mode === "penanda" && !daerahDipilih &&
            `Gambaran keseluruhan: ${fmt.format(daerahMeta.jumlah_daerah)} daerah di Pahang, ${fmt.format(daerahMeta.jumlah_aduan_penuh)} jumlah aduan keseluruhan${loading ? " · memuatkan..." : ""}. Klik bulatan sesuatu daerah untuk zoom masuk dan lihat lokasi di dalamnya.`}
          {mode === "penanda" && daerahDipilih &&
            `${daerahDipilih}: memaparkan ${fmt.format(lokasiMeta.jumlah_lokasi_dipaparkan)} lokasi bernama${
              lokasiTerpotong ? ` (teratas daripada ${fmt.format(lokasiMeta.jumlah_lokasi_penuh)} lokasi — perhalusi penapis untuk lihat selebihnya)` : ""
            }, ${fmt.format(lokasiMeta.jumlah_aduan_penuh)} jumlah aduan${loading ? " · memuatkan..." : ""}. Klik penanda untuk pecahan kategori, klik "lihat semua aduan" untuk butiran penuh.`}
        </div>

        <div className="flex items-center gap-2">
          {mode === "penanda" && daerahDipilih && (
            <button
              onClick={() => setFilters((f) => ({ ...f, daerah: "Semua" }))}
              className="text-[12.5px] font-medium text-paip-800 hover:text-paip-900 underline underline-offset-2"
            >
              &larr; Kembali ke Semua Daerah
            </button>
          )}

        <div className="inline-flex rounded-xl border border-paip-100 bg-white p-1 text-[12.5px] font-medium">
          <button
            onClick={() => setMode("heatmap")}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition-colors ${
              mode === "heatmap" ? "bg-paip-800 text-white" : "text-ink-700 hover:bg-paip-50"
            }`}
          >
            <Flame size={14} /> Heatmap
          </button>
          <button
            onClick={() => setMode("penanda")}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition-colors ${
              mode === "penanda" ? "bg-paip-800 text-white" : "text-ink-700 hover:bg-paip-50"
            }`}
          >
            <MapPin size={14} /> Penanda Aduan
          </button>
        </div>
        </div>
      </div>

      <div className="card overflow-hidden" style={{ height: "70vh" }}>
        <MapContainer
          center={center}
          zoom={8}
          minZoom={7}
          preferCanvas
          maxBounds={maxBounds || undefined}
          maxBoundsViscosity={0.8}
          style={{ height: "100%", width: "100%" }}
        >
          <LayersControl position="topright">
            <BaseLayer checked name="Peta Jalan">
              <TileLayer
                attribution='&copy; OpenStreetMap'
                url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
              />
            </BaseLayer>
            <BaseLayer name="Satelit">
              <TileLayer
                attribution='Tiles &copy; Esri'
                url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
              />
            </BaseLayer>
            <BaseLayer name="Topografi">
              <TileLayer
                attribution='Tiles &copy; Esri'
                url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}"
              />
            </BaseLayer>

            {sempadan && (
              <Overlay checked name="Sempadan Daerah">
                <GeoJSON
                  key={filters.daerah || "semua"}
                  data={sempadan}
                  style={gayaSempadan}
                  onEachFeature={(feature, layer) => {
                    layer.bindTooltip(feature.properties.DISTRICT, { sticky: true, direction: "center" });
                  }}
                />
              </Overlay>
            )}
          </LayersControl>

          <FokusDaerah daerah={filters.daerah} sempadan={sempadan} pahangBounds={pahangBounds} />

          {mode === "heatmap" && <HeatmapLayer points={heatPoints} visible={mode === "heatmap"} />}

          {mode === "penanda" && !daerahDipilih && (
            <DaerahLayer
              points={daerahPoints}
              onPilihDaerah={(d) => setFilters((f) => ({ ...f, daerah: d }))}
            />
          )}

          {mode === "penanda" && daerahDipilih && (
            <LokasiLayer points={lokasiPoints} filters={debouncedFilters} onPilihLokasi={setLokasiDipilih} />
          )}
        </MapContainer>
      </div>

      <div className="card p-4 flex flex-wrap gap-4">
        {Object.entries(KATEGORI_WARNA).map(([k, warna]) => (
          <span key={k} className="flex items-center gap-2 text-[12.5px] text-ink-700">
            <span className="h-2.5 w-2.5 rounded-full" style={{ background: warna }} />
            {k}
          </span>
        ))}
      </div>

      {lokasiDipilih && (
        <LocationDetailPanel
          lokasiUtama={lokasiDipilih.lokasiUtama}
          daerah={lokasiDipilih.daerah}
          onClose={() => setLokasiDipilih(null)}
        />
      )}
    </div>
  );
}
