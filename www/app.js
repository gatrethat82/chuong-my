/* global L */
(function () {
  'use strict';

  const CAT_LABELS = {
    DUONG: 'Đường chính',
    NGO: 'Ngõ',
    NGACH: 'Ngách',
    HEM: 'Hẻm'
  };

  const CAT_COLORS = {
    DUONG: '#f59e0b',
    NGO: '#38bdf8',
    NGACH: '#34d399',
    HEM: '#c084fc'
  };

  const state = {
    db: null,
    housesDb: null,
    overrides: { routes: {}, addedAssets: [], addedHouses: [] },
    layersVisible: {
      DUONG: true,
      NGO: true,
      NGACH: true,
      HEM: true,
      SONHA: true,
      LIGHTS: true,
      ASSETS: true,
      LANDMARKS: true
    },
    surveyMode: false,
    selectedRoute: null,
    catalogFilter: 'ALL',
    authUser: null,
    authToken: localStorage.getItem('chuong_my_gis_token') || '',
    pendingCount: 0,
    requests: [],
    approvalFilter: 'PENDING'
  };

  // =========================================================================
  // 1. Initialize Leaflet Satellite Map (Zero API Key Free Satellite Tiles)
  // =========================================================================
  const canvasRenderer = L.canvas({ padding: 0.5, tolerance: 10 });

  const map = L.map('map', {
    center: [20.9228, 105.7024],
    zoom: 15,
    minZoom: 12,
    maxZoom: 22,
    zoomControl: false,
    preferCanvas: true,
    renderer: canvasRenderer
  });

  const basemaps = {
    google_sat: L.tileLayer('https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}', {
      maxNativeZoom: 20,
      maxZoom: 22,
      attribution: 'Ảnh vệ tinh Google'
    }),
    google_hybrid: L.tileLayer('https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}', {
      maxNativeZoom: 20,
      maxZoom: 22,
      attribution: 'Google Satellite Hybrid'
    }),
    esri_sat: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      maxNativeZoom: 19,
      maxZoom: 22,
      attribution: 'Esri World Imagery'
    }),
    osm: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxNativeZoom: 19,
      maxZoom: 22,
      attribution: '© OpenStreetMap'
    })
  };

  let activeBasemap = basemaps.google_sat;
  activeBasemap.addTo(map);

  const layerGroups = {
    HEM: L.layerGroup().addTo(map),
    NGACH: L.layerGroup().addTo(map),
    NGO: L.layerGroup().addTo(map),
    DUONG: L.layerGroup().addTo(map),
    STREET_LABELS: L.layerGroup().addTo(map),
    LANDMARKS: L.layerGroup().addTo(map),
    LIGHTS: L.layerGroup().addTo(map),
    ASSETS: L.layerGroup().addTo(map),
    PENDING_PINS: L.layerGroup().addTo(map),
    HIGHLIGHT: L.layerGroup().addTo(map)
  };

  let wardBoundaryLayer = null;

  // =========================================================================
  // 2. High-Performance HTML5 Canvas Layer for 25,783 House Numbers
  // =========================================================================
  let visibleHouseHits = [];

  const HouseCanvasLayer = L.Layer.extend({
    onAdd: function (m) {
      this._map = m;
      this._canvas = L.DomUtil.create('canvas', 'leaflet-house-canvas');
      this._canvas.style.position = 'absolute';
      this._canvas.style.top = '0';
      this._canvas.style.left = '0';
      this._canvas.style.pointerEvents = 'none';
      this._canvas.style.zIndex = '420';
      m.getPanes().overlayPane.appendChild(this._canvas);

      m.on('moveend zoomend resize', this._reset, this);
      m.on('zoomstart', this._hideDuringZoom, this);
      this._reset();
    },

    onRemove: function (m) {
      L.DomUtil.remove(this._canvas);
      m.off('moveend zoomend resize', this._reset, this);
      m.off('zoomstart', this._hideDuringZoom, this);
    },

    _hideDuringZoom: function () {
      if (this._canvas) this._canvas.style.opacity = '0.15';
    },

    _reset: function () {
      if (!this._map || !this._canvas) return;
      this._canvas.style.opacity = '1';
      const topLeft = this._map.containerPointToLayerPoint([0, 0]);
      L.DomUtil.setPosition(this._canvas, topLeft);
      this.redraw();
    },

    redraw: function () {
      visibleHouseHits = [];
      if (!this._map || !this._canvas) return;
      const size = this._map.getSize();
      const dpr = window.devicePixelRatio || 1;
      this._canvas.width = size.x * dpr;
      this._canvas.height = size.y * dpr;
      this._canvas.style.width = size.x + 'px';
      this._canvas.style.height = size.y + 'px';

      const ctx = this._canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size.x, size.y);

      const zoom = this._map.getZoom();
      const zoomHint = document.getElementById('zoomHint');
      if (zoomHint) {
        zoomHint.classList.toggle('hidden', zoom >= 17 || !state.layersVisible.SONHA);
      }

      if (!state.layersVisible.SONHA || !state.housesDb) return;

      const bounds = this._map.getBounds().pad(0.08);
      const south = bounds.getSouth(), north = bounds.getNorth();
      const west = bounds.getWest(), east = bounds.getEast();
      const items = state.housesDb.items;

      // Zoom 15.5 - 16: subtle rooftop dots so user sees house coverage
      if (zoom >= 16 && zoom < 17) {
        ctx.fillStyle = 'rgba(251, 113, 133, 0.72)';
        for (let i = 0; i < items.length; i += 2) {
          const h = items[i];
          if (h[0] < south || h[0] > north || h[1] < west || h[1] > east) continue;
          const pt = this._map.latLngToContainerPoint([h[0], h[1]]);
          ctx.fillRect(pt.x - 1.5, pt.y - 1.5, 3, 3);
        }
        return;
      }

      if (zoom < 17) return;

      // Zoom >= 17: Crisp house-number badges with 2D grid collision avoidance
      const cellW = zoom >= 20 ? 18 : zoom >= 19 ? 26 : zoom >= 18 ? 34 : 46;
      const cellH = zoom >= 20 ? 14 : zoom >= 19 ? 18 : 22;
      const occupied = new Set();

      const fontSize = zoom >= 20 ? 11.5 : zoom >= 19 ? 10.5 : 9.5;
      ctx.font = `700 ${fontSize}px "Be Vietnam Pro", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      const borderColors = ['#f59e0b', '#38bdf8', '#34d399', '#c084fc'];

      // Draw crisp Ngõ / Ngách / Hẻm name badges on Canvas at Zoom >= 17
      if (state.db && state.db.routes) {
        const alleyOccupied = new Set();
        const aCellW = zoom >= 19 ? 84 : zoom >= 18 ? 105 : 130;
        const aCellH = zoom >= 19 ? 28 : 36;
        const aFontSize = zoom >= 19 ? 10.5 : 9.5;
        ctx.font = `700 ${aFontSize}px "Be Vietnam Pro", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        const alleyFill = { NGO: 'rgba(14, 116, 144, 0.90)', NGACH: 'rgba(4, 120, 87, 0.90)', HEM: 'rgba(107, 33, 168, 0.90)' };
        const alleyStroke = { NGO: '#38bdf8', NGACH: '#34d399', HEM: '#c084fc' };

        for (let i = 0; i < state.db.routes.length; i++) {
          const r = state.db.routes[i];
          if (r.cat === 'DUONG') continue;
          if (!state.layersVisible[r.cat]) continue;
          if ((r.cat === 'NGACH' || r.cat === 'HEM') && zoom < 18) continue;
          if (!r.shortLabel || r.shortLabel.includes('chưa gắn') || r.shortLabel.includes('nhánh')) continue;

          const lat = r.center[0], lng = r.center[1];
          if (lat < south || lat > north || lng < west || lng > east) continue;

          const pt = this._map.latLngToContainerPoint([lat, lng]);
          const gx = Math.floor(pt.x / aCellW);
          const gy = Math.floor(pt.y / aCellH);
          const gKey = gx + ':' + gy;
          if (alleyOccupied.has(gKey)) continue;
          alleyOccupied.add(gKey);

          const textW = ctx.measureText(r.shortLabel).width;
          const bw = textW + 10;
          const bh = aFontSize + 7;
          const rx = pt.x - bw / 2;
          const ry = pt.y - bh / 2;

          ctx.fillStyle = alleyFill[r.cat];
          ctx.strokeStyle = alleyStroke[r.cat];
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          if (ctx.roundRect) ctx.roundRect(rx, ry, bw, bh, 5);
          else ctx.rect(rx, ry, bw, bh);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = '#f8fafc';
          ctx.fillText(r.shortLabel, pt.x, pt.y + 0.5);
        }

        // Restore house number font
        ctx.font = `700 ${fontSize}px "Be Vietnam Pro", sans-serif`;
      }

      // Combine base DWG houses + newly surveyed houses
      const allLists = [
        { list: items, isCustom: false },
        {
          list: (state.overrides.addedHouses || []).map(ah => [ah.lat, ah.lng, ah.number, -1, ah.category || 0, ah]),
          isCustom: true
        }
      ];

      for (const group of allLists) {
        for (let i = 0; i < group.list.length; i++) {
          const h = group.list[i];
          const lat = h[0], lng = h[1];
          if (lat < south || lat > north || lng < west || lng > east) continue;

          const pt = this._map.latLngToContainerPoint([lat, lng]);
          const gx = Math.floor(pt.x / cellW);
          const gy = Math.floor(pt.y / cellH);
          const gKey = gx + ':' + gy;

          if (zoom < 21 && !group.isCustom && occupied.has(gKey)) continue;
          occupied.add(gKey);

          const label = String(h[2]);
          const catIdx = h[4] || 0;
          const w = Math.max(18, label.length * (fontSize * 0.64) + 8);
          const bh = fontSize + 6;
          const rx = pt.x - w / 2;
          const ry = pt.y - bh / 2;

          ctx.fillStyle = group.isCustom ? 'rgba(6, 78, 59, 0.94)' : 'rgba(15, 23, 42, 0.88)';
          ctx.strokeStyle = borderColors[catIdx] || '#fb7185';
          ctx.lineWidth = 1.3;

          ctx.beginPath();
          if (ctx.roundRect) {
            ctx.roundRect(rx, ry, w, bh, 4);
          } else {
            ctx.rect(rx, ry, w, bh);
          }
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = '#ffffff';
          ctx.fillText(label, pt.x, pt.y + 0.5);

          visibleHouseHits.push({
            x: pt.x,
            y: pt.y,
            r: Math.max(w, bh) / 2 + 6,
            data: h,
            isCustom: group.isCustom
          });
        }
      }
    }
  });

  const houseCanvas = new HouseCanvasLayer();
  houseCanvas.addTo(map);

  // =========================================================================
  // 3. Generate Default 7-Category Infrastructure Profile + Merge Overrides
  // =========================================================================
  function getRouteFullProfile(route) {
    const ov = state.overrides.routes[route.id];
    const cat = route.cat;
    const len = route.len || 100;
    const name = route.name;
    const numSeed = parseInt(route.id.replace(/\D/g, ''), 10) || 1;

    const cw = route.cadWidth;
    let base;
    if (cat === 'DUONG') {
      const isMajor = len > 700 || /QUỐC LỘ|CHÚC SƠN|CHƯƠNG ĐỨC|BẮC SƠN|TIÊN LỮ|PHỤNG CHÂU/i.test(name);
      const totalW = cw ? cw.med : (isMajor ? 16.5 : 11.0);
      const bHe = totalW >= 12 ? 2.5 : totalW >= 9 ? 1.5 : totalW >= 7 ? 0.8 : 0;
      const bMat = Number(Math.max(2.5, totalW - bHe * 2).toFixed(1));
      base = {
        tenTuyen: name,
        phanCap: 'DUONG',
        beRongNen: Number(totalW.toFixed(1)),
        beRongMat: bMat,
        beRongHeTrai: bHe,
        beRongHePhai: bHe,
        chieuRongCadLabel: cw ? `${cw.label} m` : `${totalW.toFixed(1)} m (ước tính)`,
        doDocNgang: '2.0% dốc 2 mái',
        ketCauMat: isMajor
          ? 'Bê tông nhựa chặt C12.5 dày 7cm + BTN C19 dày 7cm'
          : 'Bê tông nhựa nóng C12.5 dày 7cm',
        ketCauNenMong: 'Cấp phối đá dăm loại I dày 18cm + CPĐD loại II dày 25cm, đầm K98',
        chatLuongDuong: numSeed % 6 === 0 ? 'Trung bình (cần duy tu dặm vá cục bộ)' : 'Tốt (êm thuận, đồng bộ)',
        loaiRanh: isMajor
          ? 'Cống tròn BTCT D800mm chạy dọc hai bên dưới vỉa hè'
          : 'Rãnh hộp BTXM B500xH600mm đậy tấm đan chịu lực',
        soHoGa: Math.max(4, Math.round(len / 35)),
        tinhTrangRanh: numSeed % 5 === 0 ? 'Đọng bùn một số hố ga, cần nạo vét định kỳ' : 'Thông thoáng, tấm đan nguyên vẹn',
        bienBao: route.excelStats
          ? `Biển tên đường "${name}" • Thống kê: ${route.excelStats.bienNgo} biển ngõ, ${route.excelStats.bienNgach + route.excelStats.bienHem} biển ngách/hẻm (Cột L1:${route.excelStats.bienL1}, L2:${route.excelStats.bienL2}, L3:${route.excelStats.bienL3})`
          : `Biển tên đường "${name}" phản quang đầu–cuối tuyến, biển giao cắt QCVN 41 (W.207, P.130) - Tổng ${Math.max(3, Math.round(len / 200))} biển`,
        tinhTrangBien: 'Đầy đủ, phản quang rõ ban đêm',
        cayXanh: `${isMajor ? 'Sấu đô thị, Bàng Đài Loan' : 'Bàng Đài Loan, Bằng lăng'} (~${Math.max(6, Math.round(len / 13))} cây, D1.3 = 18–30cm, cự ly 10–12m/cây)`,
        tinhTrangCay: 'Sinh trưởng tốt, đã cắt tỉa gọn tán trước mùa mưa bão',
        heDuong: isMajor
          ? `Lát đá tự nhiên băm nhám 30x30cm, bó vỉa đá Granite vát lối lên xuống (${bHe}m mỗi bên)`
          : `Lát gạch Terrazzo 40x40cm, bó vỉa BTXM M250 đúc sẵn (${bHe}m mỗi bên)`,
        tinhTrangHe: 'Khá đồng bộ, thông thoáng cho người đi bộ'
      };
    } else if (cat === 'NGO') {
      const totalW = cw ? cw.med : 4.5;
      const bHe = totalW >= 5.0 ? 0.3 : 0.2;
      const bMat = Number(Math.max(1.5, totalW - bHe * 2).toFixed(1));
      base = {
        tenTuyen: name,
        phanCap: 'NGO',
        beRongNen: Number(totalW.toFixed(1)),
        beRongMat: bMat,
        beRongHeTrai: bHe,
        beRongHePhai: bHe,
        chieuRongCadLabel: cw ? `${cw.label} m` : `${totalW.toFixed(1)} m (ước tính)`,
        doDocNgang: '1.5% thu nước về rãnh',
        ketCauMat: numSeed % 2 === 0 ? 'Bê tông xi măng M250 dày 18cm' : 'Thảm BTN hạt mịn C9.5 dày 5cm trên nền BTXM',
        ketCauNenMong: 'Móng cấp phối đá dăm dày 15cm đầm chặt K95',
        chatLuongDuong: 'Tốt, mặt ngõ bằng phẳng',
        loaiRanh: 'Rãnh xây gạch đặc M75 / BTXM B400xH500mm đậy tấm đan BTCT',
        soHoGa: Math.max(2, Math.round(len / 24)),
        tinhTrangRanh: numSeed % 7 === 0 ? 'Có 1–2 tấm đan cập kênh cần kê chèn lại' : 'Thoát nước tốt',
        bienBao: `Biển tên "${name}" nền xanh chữ trắng đầu ngõ (${route.excelSigns || 1} biển theo thống kê)`,
        tinhTrangBien: 'Rõ nét',
        cayXanh: `Cây bóng mát phân tán đầu ngõ / hộ dân trồng gọn (~${Math.max(0, Math.round(len / 45))} cây)`,
        tinhTrangCay: 'Không che khuất tầm nhìn lưu thông',
        heDuong: 'Không bố trí vỉa hè cao (gờ biên đan rãnh BTXM rộng 0.25m phẳng mặt ngõ)',
        tinhTrangHe: 'Thông thoáng'
      };
    } else {
      const isNgach = cat === 'NGACH';
      const w = cw ? cw.med : (isNgach ? 2.8 : 2.0);
      base = {
        tenTuyen: name,
        phanCap: cat,
        beRongNen: Number(w.toFixed(1)),
        beRongMat: Number(w.toFixed(1)),
        beRongHeTrai: 0,
        beRongHePhai: 0,
        chieuRongCadLabel: cw ? `${cw.label} m` : `${w.toFixed(1)} m (ước tính)`,
        doDocNgang: 'Dốc lòng thuyền thu nước tim giữa',
        ketCauMat: 'Bê tông xi măng M250 dày 15cm',
        ketCauNenMong: 'Lớp đệm đá dăm / cát đầm chặt dày 10cm',
        chatLuongDuong: 'Ổn định',
        loaiRanh: 'Rãnh dọc giữa tim B300xH400mm đậy tấm đan BTCT phẳng mặt',
        soHoGa: Math.max(2, Math.round(len / 20)),
        tinhTrangRanh: 'Thông thoáng',
        bienBao: `Biển tên ${isNgach ? 'ngách' : 'hẻm'} "${name}" gắn tường đầu lối rẽ (${route.excelSigns || 1} biển theo thống kê)`,
        tinhTrangBien: 'Tốt',
        cayXanh: 'Không bố trí cây trồng dưới lòng đường hẹp',
        tinhTrangCay: 'Đảm bảo tĩnh không PCCC & sinh hoạt',
        heDuong: 'Không có hè đường (mặt BTXM tiếp giáp tường nhà dân)',
        tinhTrangHe: 'Sạch sẽ'
      };
    }

    return ov ? { ...base, ...ov } : base;
  }

  // =========================================================================
  // 4. Interactive SVG Cross-Section Schematic Builder
  // =========================================================================
  function buildCrossSectionSvg(p) {
    const heL = Math.max(0, Number(p.beRongHeTrai) || 0);
    const heR = Math.max(0, Number(p.beRongHePhai) || 0);
    const mat = Math.max(1.5, Number(p.beRongMat) || 3.5);
    const total = Number((heL + mat + heR).toFixed(2));

    const W = 380, H = 132;
    const padX = 22;
    const drawW = W - padX * 2;
    const scale = drawW / Math.max(total, 2.0);

    const wHeL = heL * scale;
    const wMat = mat * scale;
    const wHeR = heR * scale;

    const x0 = padX;
    const x1 = x0 + wHeL;
    const x2 = x1 + wMat;
    const x3 = x2 + wHeR;
    const yRoad = 74;
    const hasSidewalk = heL >= 0.8 || heR >= 0.8;

    return `
      <svg viewBox="0 0 ${W} ${H}" width="100%" height="132" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <pattern id="soil" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="8" stroke="#475569" stroke-width="1.5" />
          </pattern>
        </defs>

        <!-- Subgrade / Ket cau nen mong -->
        <rect x="${x0}" y="${yRoad + 6}" width="${drawW}" height="18" fill="url(#soil)" stroke="#475569" stroke-width="1"/>
        <rect x="${x1}" y="${yRoad + 2}" width="${wMat}" height="7" fill="#64748b" />

        <!-- He trai -->
        ${wHeL > 2 ? `<rect x="${x0}" y="${yRoad - 6}" width="${wHeL}" height="12" fill="#94a3b8" stroke="#cbd5e1" stroke-width="1"/>` : ''}
        <!-- Mat duong -->
        <polygon points="${x1},${yRoad + 2} ${(x1 + x2) / 2},${yRoad - 1} ${x2},${yRoad + 2} ${x2},${yRoad + 6} ${x1},${yRoad + 6}" fill="#334155" stroke="#f59e0b" stroke-width="1.6"/>
        <!-- Tim duong -->
        <line x1="${(x1 + x2) / 2}" y1="${yRoad - 16}" x2="${(x1 + x2) / 2}" y2="${yRoad + 14}" stroke="#fbbf24" stroke-dasharray="4,3" stroke-width="1.2"/>
        <!-- He phai -->
        ${wHeR > 2 ? `<rect x="${x2}" y="${yRoad - 6}" width="${wHeR}" height="12" fill="#94a3b8" stroke="#cbd5e1" stroke-width="1"/>` : ''}

        <!-- Ranh thoat nuoc -->
        ${
          hasSidewalk
            ? `<rect x="${x1 - 7}" y="${yRoad + 4}" width="8" height="12" fill="#0ea5e9" stroke="#bae6fd" stroke-width="1"/>
               <rect x="${x2 - 1}" y="${yRoad + 4}" width="8" height="12" fill="#0ea5e9" stroke="#bae6fd" stroke-width="1"/>`
            : `<rect x="${(x1 + x2) / 2 - 5}" y="${yRoad + 4}" width="10" height="11" fill="#0ea5e9" stroke="#bae6fd" stroke-width="1"/>`
        }

        <!-- Cay xanh & Bien bao minh hoa -->
        ${
          hasSidewalk && wHeL >= 16
            ? `<line x1="${x0 + wHeL * 0.45}" y1="${yRoad - 6}" x2="${x0 + wHeL * 0.45}" y2="${yRoad - 24}" stroke="#a16207" stroke-width="3"/>
               <circle cx="${x0 + wHeL * 0.45}" cy="${yRoad - 31}" r="11" fill="#16a34a" stroke="#86efac" stroke-width="1.2"/>`
            : ''
        }
        ${
          wHeR >= 12
            ? `<line x1="${x2 + wHeR * 0.55}" y1="${yRoad - 6}" x2="${x2 + wHeR * 0.55}" y2="${yRoad - 26}" stroke="#cbd5e1" stroke-width="2"/>
               <rect x="${x2 + wHeR * 0.55 - 8}" y="${yRoad - 36}" width="16" height="10" rx="2" fill="#2563eb" stroke="#fff" stroke-width="1"/>`
            : `<line x1="${x2 - 3}" y1="${yRoad}" x2="${x2 - 3}" y2="${yRoad - 22}" stroke="#cbd5e1" stroke-width="1.8"/>
               <rect x="${x2 - 11}" y="${yRoad - 31}" width="16" height="9" rx="2" fill="#2563eb" stroke="#fff" stroke-width="1"/>`
        }

        <!-- Dimension Lines -->
        <line x1="${x0}" y1="106" x2="${x3}" y2="106" stroke="#38bdf8" stroke-width="1.2"/>
        <line x1="${x0}" y1="101" x2="${x0}" y2="111" stroke="#38bdf8" stroke-width="1.2"/>
        <line x1="${x3}" y1="101" x2="${x3}" y2="111" stroke="#38bdf8" stroke-width="1.2"/>
        <text x="${(x0 + x3) / 2}" y="121" fill="#bae6fd" font-size="10.5" font-weight="700" text-anchor="middle">
          Tổng bề rộng nền B = ${total}m (Mặt ${mat}m${heL + heR > 0 ? ` + Hè ${heL}m / ${heR}m` : ''})
        </text>
        <text x="${(x1 + x2) / 2}" y="${yRoad - 7}" fill="#fde68a" font-size="9.5" font-weight="700" text-anchor="middle">
          Mặt ${mat}m
        </text>
      </svg>
    `;
  }

  // =========================================================================
  // 5. Render Map Layers from Loaded GIS Database
  // =========================================================================
  function renderRoutesAndMarkers() {
    if (!state.db) return;
    layerGroups.DUONG.clearLayers();
    layerGroups.NGO.clearLayers();
    layerGroups.NGACH.clearLayers();
    layerGroups.HEM.clearLayers();
    layerGroups.STREET_LABELS.clearLayers();
    layerGroups.LANDMARKS.clearLayers();
    layerGroups.ASSETS.clearLayers();

    // Permanent non-interactive dashed administrative boundary of Phường Chương Mỹ (not a traffic layer!)
    if (wardBoundaryLayer) {
      map.removeLayer(wardBoundaryLayer);
      wardBoundaryLayer = null;
    }
    if (state.db.wardBoundary && state.db.wardBoundary.length > 2) {
      wardBoundaryLayer = L.polyline(state.db.wardBoundary, {
        color: '#f8fafc',
        weight: 2.2,
        opacity: 0.85,
        dashArray: '10, 7',
        interactive: false,
        renderer: canvasRenderer
      }).addTo(map);
    }

    const styleByCat = {
      DUONG: { color: '#f59e0b', weight: 4.5, opacity: 0.95 },
      NGO: { color: '#38bdf8', weight: 2.6, opacity: 0.88 },
      NGACH: { color: '#34d399', weight: 2.0, opacity: 0.85 },
      HEM: { color: '#c084fc', weight: 1.8, opacity: 0.85, dashArray: '4,3' }
    };

    for (const r of state.db.routes) {
      const poly = L.polyline(r.coords, {
        ...styleByCat[r.cat],
        renderer: canvasRenderer
      });
      poly.on('click', function (ev) {
        L.DomEvent.stopPropagation(ev);
        if (state.surveyMode) {
          openSurveyForm(ev.latlng.lat, ev.latlng.lng, r.name);
          return;
        }
        selectRoute(r, false);
      });
      layerGroups[r.cat].addLayer(poly);
    }

    // Street Name Pills
    for (const sl of state.db.streetLabels) {
      const icon = L.divIcon({
        className: '',
        html: `<div class="street-pill-label">${escapeHtml(sl.name)}</div>`,
        iconSize: null
      });
      L.marker([sl.lat, sl.lng], { icon, interactive: false }).addTo(layerGroups.STREET_LABELS);
    }

    // Landmarks (UBND, Schools, Temples...)
    for (const lm of state.db.landmarks) {
      const m = L.circleMarker([lm.lat, lm.lng], {
        radius: 5,
        fillColor: '#3b82f6',
        color: '#ffffff',
        weight: 1.5,
        fillOpacity: 0.95,
        renderer: canvasRenderer
      });
      m.bindTooltip(escapeHtml(lm.name), { direction: 'top', className: 'landmark-label' });
      m.on('click', function (ev) {
        L.DomEvent.stopPropagation(ev);
        openLandmarkSheet(lm);
      });
      layerGroups.LANDMARKS.addLayer(m);
    }

    renderAssetsLayer();
    renderLightsLayer();
    updateZoomDependentVisibility();
  }

  function getAllLights() {
    const base = (state.db && state.db.streetlights) ? state.db.streetlights : [];
    const customLights = (state.overrides.addedAssets || [])
      .filter(a => a.type === 'DEN_CHIEU_SANG')
      .map(a => ({
        id: a.id,
        kind: 'POLE',
        routeName: a.routeName || 'Phường Chương Mỹ',
        title: a.title,
        poleType: a.spec || 'Cột đèn chiếu sáng đô thị H=8m',
        lampType: 'Đèn LED chiếu sáng công cộng',
        powerW: 120,
        side: 'Khảo sát GPS thực địa',
        kmPos: 'Bổ sung mới',
        cabinet: 'Chưa gắn tủ điều khiển',
        schedule: '18:00 – 05:30',
        status: a.status || 'Đang sáng tốt',
        statusCode: /hỏng|tắt/i.test(a.status || '') ? 'FAULT' : /chập chờn/i.test(a.status || '') ? 'WARN' : 'OK',
        lat: a.lat,
        lng: a.lng
      }));
    const statusOv = state.overrides.lightStatus || {};
    return [...base, ...customLights].map(l => {
      const ov = statusOv[l.id];
      return ov ? { ...l, status: ov.status, statusCode: ov.statusCode } : l;
    });
  }

  function renderLightsLayer() {
    layerGroups.LIGHTS.clearLayers();
    if (!state.db) return;
    const lights = getAllLights();
    const cntEl = document.getElementById('cntLights');
    if (cntEl) cntEl.textContent = lights.length;

    for (const l of lights) {
      const isCab = l.kind === 'CABINET';
      const isFault = l.statusCode === 'FAULT';
      const isWarn = l.statusCode === 'WARN';
      const coreColor = isCab ? '#38bdf8' : isFault ? '#ef4444' : isWarn ? '#fb923c' : '#fde047';
      const haloColor = isCab ? '#0ea5e9' : isFault ? '#ef4444' : isWarn ? '#f97316' : '#facc15';

      // Soft illumination halo on dark satellite map
      L.circleMarker([l.lat, l.lng], {
        radius: isCab ? 13 : 11,
        fillColor: haloColor,
        fillOpacity: isFault ? 0.25 : 0.28,
        stroke: false,
        interactive: false,
        renderer: canvasRenderer
      }).addTo(layerGroups.LIGHTS);

      const m = L.circleMarker([l.lat, l.lng], {
        radius: isCab ? 6.5 : 4.8,
        fillColor: coreColor,
        color: '#0f172a',
        weight: 1.6,
        fillOpacity: 1,
        renderer: canvasRenderer
      });
      m.bindTooltip(
        `${isCab ? '⚡' : '💡'} ${escapeHtml(l.id)} • ${escapeHtml(l.status)}`,
        { direction: 'top', className: 'landmark-label' }
      );
      m.on('click', function (ev) {
        L.DomEvent.stopPropagation(ev);
        openLightSheet(l);
      });
      layerGroups.LIGHTS.addLayer(m);
    }
  }

  function renderAssetsLayer() {
    layerGroups.ASSETS.clearLayers();
    if (!state.db) return;
    const allAssets = [...state.db.assets, ...(state.overrides.addedAssets || []).filter(a => a.type !== 'DEN_CHIEU_SANG')];
    for (const a of allAssets) {
      const isTree = a.type === 'CAY_XANH';
      const isDrain = a.type === 'RANH_SU_CO';
      const color = isTree ? '#22c55e' : isDrain ? '#f97316' : '#ef4444';
      const m = L.circleMarker([a.lat, a.lng], {
        radius: 5.5,
        fillColor: color,
        color: '#ffffff',
        weight: 1.5,
        fillOpacity: 0.95,
        renderer: canvasRenderer
      });
      m.on('click', function (ev) {
        L.DomEvent.stopPropagation(ev);
        openAssetSheet(a);
      });
      layerGroups.ASSETS.addLayer(m);
    }
  }

  function updateZoomDependentVisibility() {
    const z = map.getZoom();
    toggleGroupOnMap('DUONG', state.layersVisible.DUONG);
    toggleGroupOnMap('STREET_LABELS', state.layersVisible.DUONG && z >= 14);
    toggleGroupOnMap('NGO', state.layersVisible.NGO && z >= 14);
    toggleGroupOnMap('NGACH', state.layersVisible.NGACH && z >= 15);
    toggleGroupOnMap('HEM', state.layersVisible.HEM && z >= 15);
    toggleGroupOnMap('LIGHTS', state.layersVisible.LIGHTS && z >= 13);
    toggleGroupOnMap('ASSETS', state.layersVisible.ASSETS && z >= 15);
    toggleGroupOnMap('LANDMARKS', state.layersVisible.LANDMARKS && z >= 15);
  }

  function toggleGroupOnMap(key, show) {
    const grp = layerGroups[key];
    if (!grp) return;
    if (show && !map.hasLayer(grp)) map.addLayer(grp);
    if (!show && map.hasLayer(grp)) map.removeLayer(grp);
  }

  map.on('zoomend', updateZoomDependentVisibility);

  // Map Tap Handler: Survey Mode OR House Number Canvas Hit-Test
  map.on('click', function (ev) {
    document.getElementById('basemapMenu').classList.add('hidden');
    document.getElementById('searchResults').classList.add('hidden');

    if (state.surveyMode) {
      openSurveyForm(ev.latlng.lat, ev.latlng.lng, '');
      return;
    }

    // Check if user tapped a house number badge on the Canvas layer
    const pt = map.latLngToContainerPoint(ev.latlng);
    let bestHit = null;
    let bestDist = Infinity;
    for (let i = 0; i < visibleHouseHits.length; i++) {
      const hit = visibleHouseHits[i];
      const d = Math.hypot(hit.x - pt.x, hit.y - pt.y);
      if (d <= hit.r && d < bestDist) {
        bestDist = d;
        bestHit = hit;
      }
    }
    if (bestHit) {
      openHouseSheet(bestHit.data, bestHit.isCustom);
    }
  });

  // =========================================================================
  // 6. Route 7-Category Detail Bottom Sheet + Inline Editor
  // =========================================================================
  function selectRoute(route, flyTo) {
    state.selectedRoute = route;
    layerGroups.HIGHLIGHT.clearLayers();

    L.polyline(route.coords, {
      color: '#ffffff',
      weight: 9,
      opacity: 0.55,
      renderer: canvasRenderer
    }).addTo(layerGroups.HIGHLIGHT);

    L.polyline(route.coords, {
      color: '#fde047',
      weight: 5,
      opacity: 1,
      renderer: canvasRenderer
    }).addTo(layerGroups.HIGHLIGHT);

    if (flyTo) {
      const b = L.latLngBounds(route.coords);
      map.flyToBounds(b.pad(0.25), { maxZoom: 18, duration: 0.65 });
    }

    const p = getRouteFullProfile(route);
    const gmapsUrl = `https://www.google.com/maps/dir/?api=1&destination=${route.center[0]},${route.center[1]}`;
    const ex = route.excelStats;
    const excelBadge = route.excelMatched
      ? `<span class="excel-verified-pill">✓ Khớp Excel</span>`
      : ex
        ? `<span class="excel-verified-pill">✓ Có thống kê Excel</span>`
        : '';
    const excelCardHtml = ex
      ? `
        <div class="infra-card" style="border-color:rgba(52,211,153,0.4);">
          <div class="infra-card-title">📊 Đối chiếu Bảng thống kê Excel (Thẩm định)</div>
          ${ex.hienTrangTen ? `<div class="kv-row"><span class="kv-label">Hiện trạng đặt tên</span><span class="kv-val">${escapeHtml(ex.hienTrangTen)}</span></div>` : ''}
          ${ex.officialLenM ? `<div class="kv-row"><span class="kv-label">Chiều dài theo thống kê</span><span class="kv-val"><b>${ex.officialLenM.toLocaleString('vi-VN')} m</b></span></div>` : ''}
          <div class="kv-row"><span class="kv-label">Ngõ trực thuộc</span><span class="kv-val">${ex.ngoCount} ngõ (${ex.bienNgo} biển)</span></div>
          <div class="kv-row"><span class="kv-label">Ngách trực thuộc</span><span class="kv-val">${ex.ngachCount} ngách (${ex.bienNgach} biển)</span></div>
          <div class="kv-row"><span class="kv-label">Hẻm / Xẹt trực thuộc</span><span class="kv-val">${ex.hemCount} hẻm (${ex.bienHem} biển)</span></div>
          <div class="kv-row"><span class="kv-label">Cột biển (L1 / L2 / L3 / L4)</span><span class="kv-val">${ex.bienL1} / ${ex.bienL2} / ${ex.bienL3} / ${ex.bienL4}</span></div>
        </div>
      `
      : '';

    const editBtnLabel = state.authUser
      ? (state.authUser.role === 'ADMIN' ? '✏️ Cập nhật 7 mục' : '📝 Báo cáo / Đề xuất sửa')
      : '🔐 Đăng nhập để sửa';

    const html = `
      <div class="sheet-header">
        <div>
          <span class="cat-badge badge-${route.cat}">${CAT_LABELS[route.cat]} • ${escapeHtml(route.id)}</span>${excelBadge}
          <div class="sheet-title">${escapeHtml(p.tenTuyen)}</div>
          <div class="sheet-meta">📏 Dài: <b>${route.len} m</b>${route.excelLen ? ` (Excel: ${route.excelLen}m)` : ''} • Rộng đo CAD: <b>${escapeHtml(p.chieuRongCadLabel || p.beRongNen + ' m')}</b></div>
        </div>
        <button class="close-sheet-btn" onclick="window.__closeSheet()">✕</button>
      </div>

      <div class="action-row">
        <button class="btn" onclick="window.__zoomSelectedRoute()">🎯 Phóng tới tuyến</button>
        <a class="btn" href="${gmapsUrl}" target="_blank" rel="noopener">🧭 Google Maps</a>
        <button class="btn btn-primary" onclick="window.__editSelectedRoute()">${editBtnLabel}</button>
      </div>

      <div class="cross-section-box">
        <div class="cs-caption">
          <span>📐 2. SƠ ĐỒ MẶT CẮT NGANG ĐƯỜNG</span>
          <span>Dốc ngang: ${escapeHtml(p.doDocNgang)}</span>
        </div>
        ${buildCrossSectionSvg(p)}
      </div>

      <div class="infra-grid">
        ${excelCardHtml}
        <div class="infra-card">
          <div class="infra-card-title">🛣️ 1 & 2. Thông số Tuyến & Mặt cắt đường</div>
          <div class="kv-row"><span class="kv-label">Tên tuyến</span><span class="kv-val">${escapeHtml(p.tenTuyen)}</span></div>
          <div class="kv-row"><span class="kv-label">Phân cấp</span><span class="kv-val">${CAT_LABELS[route.cat]}</span></div>
          <div class="kv-row"><span class="kv-label">Chiều rộng đo CAD (Min–Max)</span><span class="kv-val"><b style="color:#38bdf8;">${escapeHtml(p.chieuRongCadLabel || p.beRongNen + ' m')}</b>${route.cadWidth ? ` (${route.cadWidth.samples} mặt cắt)` : ''}</span></div>
          <div class="kv-row"><span class="kv-label">Bề rộng nền / mặt (TB)</span><span class="kv-val">${p.beRongNen}m / ${p.beRongMat}m</span></div>
          <div class="kv-row"><span class="kv-label">Bề rộng hè (Trái / Phải)</span><span class="kv-val">${p.beRongHeTrai}m / ${p.beRongHePhai}m</span></div>
        </div>

        <div class="infra-card">
          <div class="infra-card-title">🧱 3. Kết cấu nền – mặt đường</div>
          <div class="kv-row"><span class="kv-label">Kết cấu lớp mặt</span><span class="kv-val">${escapeHtml(p.ketCauMat)}</span></div>
          <div class="kv-row"><span class="kv-label">Kết cấu móng / nền</span><span class="kv-val">${escapeHtml(p.ketCauNenMong)}</span></div>
          <div class="kv-row"><span class="kv-label">Hiện trạng chất lượng</span><span class="kv-val">${escapeHtml(p.chatLuongDuong)}</span></div>
        </div>

        <div class="infra-card">
          <div class="infra-card-title">💧 4. Hệ thống rãnh thoát nước</div>
          <div class="kv-row"><span class="kv-label">Kết cấu & tiết diện</span><span class="kv-val">${escapeHtml(p.loaiRanh)}</span></div>
          <div class="kv-row"><span class="kv-label">Số hố ga thu nước</span><span class="kv-val">${escapeHtml(String(p.soHoGa))} hố ga</span></div>
          <div class="kv-row"><span class="kv-label">Tình trạng thoát nước</span><span class="kv-val">${escapeHtml(p.tinhTrangRanh)}</span></div>
        </div>

        <div class="infra-card">
          <div class="infra-card-title">🚸 5. Hệ thống biển báo giao thông</div>
          <div class="kv-row"><span class="kv-label">Chủng loại & số lượng</span><span class="kv-val">${escapeHtml(p.bienBao)}</span></div>
          <div class="kv-row"><span class="kv-label">Tình trạng biển</span><span class="kv-val">${escapeHtml(p.tinhTrangBien)}</span></div>
        </div>

        <div class="infra-card">
          <div class="infra-card-title">🌳 6. Hệ thống cây xanh đô thị</div>
          <div class="kv-row"><span class="kv-label">Chủng loại & quy mô</span><span class="kv-val">${escapeHtml(p.cayXanh)}</span></div>
          <div class="kv-row"><span class="kv-label">Tình trạng chăm sóc</span><span class="kv-val">${escapeHtml(p.tinhTrangCay)}</span></div>
        </div>

        <div class="infra-card">
          <div class="infra-card-title">🚶 7. Kết cấu & hiện trạng hè đường</div>
          <div class="kv-row"><span class="kv-label">Vật liệu lát & bó vỉa</span><span class="kv-val">${escapeHtml(p.heDuong)}</span></div>
          <div class="kv-row"><span class="kv-label">Hiện trạng vỉa hè</span><span class="kv-val">${escapeHtml(p.tinhTrangHe)}</span></div>
        </div>

        ${(() => {
          const rLights = getAllLights().filter(l => l.routeName === route.name || l.routeId === route.id);
          const poles = rLights.filter(l => l.kind !== 'CABINET');
          const cabs = rLights.filter(l => l.kind === 'CABINET');
          const faulty = poles.filter(l => l.statusCode !== 'OK').length;
          const totalKw = (poles.reduce((s, x) => s + (x.powerW || 120), 0) / 1000).toFixed(2);
          if (poles.length === 0) {
            return `
              <div class="infra-card">
                <div class="infra-card-title">💡 8. Hệ thống đèn chiếu sáng công cộng</div>
                <div class="kv-row"><span class="kv-label">Trạng thái dữ liệu</span><span class="kv-val">Chưa khảo sát vị trí cột (Dùng tab Khảo sát GPS để thêm)</span></div>
              </div>`;
          }
          return `
            <div class="infra-card" style="border-color:rgba(250,204,21,0.45);">
              <div class="infra-card-title">💡 8. Hệ thống đèn chiếu sáng công cộng (Demo)</div>
              <div class="kv-row"><span class="kv-label">Số lượng cột đèn</span><span class="kv-val"><b style="color:#fde047;">${poles.length} cột đèn LED</b> • ${cabs.length} tủ điều khiển</span></div>
              <div class="kv-row"><span class="kv-label">Tổng công suất lắp đặt</span><span class="kv-val">${totalKw} kW (Cự ly chuẩn ~30m so le)</span></div>
              <div class="kv-row"><span class="kv-label">Tình trạng vận hành</span><span class="kv-val">${poles.length - faulty} sáng tốt${faulty > 0 ? ` • <b style="color:#fb923c;">${faulty} cần kiểm tra/sửa</b>` : ''}</span></div>
            </div>`;
        })()}
      </div>
    `;

    showSheet(html);
  }

  window.__zoomSelectedRoute = function () {
    if (!state.selectedRoute) return;
    map.flyToBounds(L.latLngBounds(state.selectedRoute.coords).pad(0.2), { maxZoom: 19, duration: 0.5 });
  };

  window.__editSelectedRoute = function () {
    if (!state.authUser) {
      openLoginSheet('Vui lòng đăng nhập để báo cáo hoặc cập nhật thông tin tuyến');
      return;
    }
    const r = state.selectedRoute;
    if (!r) return;
    const p = getRouteFullProfile(r);
    const isAdmin = state.authUser.role === 'ADMIN';

    const html = `
      <div class="sheet-header">
        <div>
          <span class="cat-badge badge-${r.cat}">${isAdmin ? '👑 CHỦ: CẬP NHẬT TRỰC TIẾP' : '👷 PHỤ: ĐỀ XUẤT CHỜ DUYỆT'} • ${escapeHtml(r.id)}</span>
          <div class="sheet-title">${escapeHtml(p.tenTuyen)}</div>
        </div>
        <button class="close-sheet-btn" onclick="window.__cancelEditRoute()">✕</button>
      </div>

      <form id="formEditRoute">
        ${!isAdmin ? `
        <div class="form-group">
          <label>Tình trạng thực tế phát hiện (chọn nhanh hoặc tự nhập)</label>
          <select class="form-control" name="quickIssue" id="quickRouteIssue">
            <option value="">-- Đề xuất chỉnh sửa thông số 7 mục bên dưới --</option>
            <option value="Mặt đường xuất hiện ổ gà / bong tróc cần dặm vá">🚧 Mặt đường xuất hiện ổ gà / bong tróc</option>
            <option value="Vỡ tấm đan rãnh / tắc hố ga gây đọng nước">💧 Vỡ tấm đan rãnh / tắc hố ga</option>
            <option value="Biển báo mờ, nghiêng hoặc bị che khuất">🚸 Biển báo mờ, nghiêng / bị che khuất</option>
            <option value="Cây xanh gãy cành / cần cắt tỉa tán">🌳 Cây xanh gãy cành / cần cắt tỉa</option>
            <option value="Lấn chiếm vỉa hè / hư hỏng gạch lát hè">🚶 Hư hỏng hè đường / lấn chiếm vỉa hè</option>
          </select>
        </div>` : ''}
        <div class="form-group">
          <label>1. Tên tuyến (Đường / Ngõ / Ngách / Hẻm)</label>
          <input class="form-control" name="tenTuyen" value="${escapeAttr(p.tenTuyen)}" required />
        </div>
        <div class="form-row-2">
          <div class="form-group">
            <label>2a. Bề rộng mặt đường (m)</label>
            <input class="form-control" type="number" step="0.1" name="beRongMat" value="${p.beRongMat}" required />
          </div>
          <div class="form-group">
            <label>2b. Hè mỗi bên (m)</label>
            <input class="form-control" type="number" step="0.1" name="beRongHe" value="${p.beRongHeTrai}" required />
          </div>
        </div>
        <div class="form-group">
          <label>3. Kết cấu nền – mặt đường</label>
          <input class="form-control" name="ketCauMat" value="${escapeAttr(p.ketCauMat)}" />
        </div>
        <div class="form-group">
          <label>3b. Lớp móng nền & chất lượng</label>
          <input class="form-control" name="ketCauNenMong" value="${escapeAttr(p.ketCauNenMong)}" />
        </div>
        <div class="form-group">
          <label>4. Rãnh thoát nước (Loại, tiết diện & tình trạng)</label>
          <input class="form-control" name="loaiRanh" value="${escapeAttr(p.loaiRanh)}" />
        </div>
        <div class="form-group">
          <label>5. Hệ thống biển báo</label>
          <input class="form-control" name="bienBao" value="${escapeAttr(p.bienBao)}" />
        </div>
        <div class="form-group">
          <label>6. Hệ thống cây xanh</label>
          <input class="form-control" name="cayXanh" value="${escapeAttr(p.cayXanh)}" />
        </div>
        <div class="form-group">
          <label>7. Kết cấu & tình trạng hè đường</label>
          <input class="form-control" name="heDuong" value="${escapeAttr(p.heDuong)}" />
        </div>
        ${!isAdmin ? `
        <div class="form-group">
          <label>Ghi chú hiện trường gửi Tài khoản chủ</label>
          <input class="form-control" name="reporterNote" id="routeReporterNote" placeholder="Mô tả chi tiết vị trí / mức độ hư hỏng..." />
        </div>
        <div class="form-group">
          <label>📷 Ảnh chụp hiện trường (tùy chọn)</label>
          <input class="form-control" type="file" accept="image/*" capture="environment" id="routePhotoInput" />
        </div>` : ''}

        <div class="action-row" style="margin-top:12px;">
          <button type="button" class="btn" onclick="window.__cancelEditRoute()">Hủy</button>
          <button type="submit" class="btn btn-primary">${isAdmin ? '💾 Lưu trực tiếp vào dữ liệu chung' : '📤 Gửi Tài khoản chủ phê duyệt'}</button>
        </div>
      </form>
    `;

    showSheet(html);

    const quickSel = document.getElementById('quickRouteIssue');
    if (quickSel) {
      quickSel.addEventListener('change', () => {
        const noteEl = document.getElementById('routeReporterNote');
        if (quickSel.value && noteEl && !noteEl.value) noteEl.value = quickSel.value;
      });
    }

    document.getElementById('formEditRoute').addEventListener('submit', async function (e) {
      e.preventDefault();
      const fd = new FormData(e.target);
      const bMat = Number(fd.get('beRongMat')) || 3.5;
      const bHe = Number(fd.get('beRongHe')) || 0;
      const updated = {
        ...p,
        tenTuyen: fd.get('tenTuyen'),
        beRongMat: bMat,
        beRongHeTrai: bHe,
        beRongHePhai: bHe,
        beRongNen: Number((bMat + bHe * 2).toFixed(2)),
        ketCauMat: fd.get('ketCauMat'),
        ketCauNenMong: fd.get('ketCauNenMong'),
        loaiRanh: fd.get('loaiRanh'),
        bienBao: fd.get('bienBao'),
        cayXanh: fd.get('cayXanh'),
        heDuong: fd.get('heDuong')
      };

      if (isAdmin) {
        const res = await apiFetch('/api/route-override', {
          method: 'POST',
          body: JSON.stringify({ routeId: r.id, profile: updated })
        });
        if (res.ok) {
          state.overrides.routes[r.id] = updated;
          saveLocalOverrides();
          r.name = updated.tenTuyen;
          showToast('👑 Đã lưu trực tiếp lên dữ liệu chung!');
          selectRoute(r, false);
        } else {
          const err = await res.json().catch(() => ({}));
          showToast(err.error || 'Lỗi lưu dữ liệu');
        }
      } else {
        const photoInput = document.getElementById('routePhotoInput');
        const photoDataUrl = photoInput?.files?.[0] ? await compressPhotoFile(photoInput.files[0]) : null;
        const note = String(fd.get('reporterNote') || fd.get('quickIssue') || 'Đề xuất cập nhật thông số tuyến').trim();
        const res = await apiFetch('/api/requests/submit', {
          method: 'POST',
          body: JSON.stringify({
            targetType: 'ROUTE',
            targetId: r.id,
            targetName: p.tenTuyen,
            actionType: 'UPDATE_INFO',
            beforeData: {
              tenTuyen: p.tenTuyen,
              beRongMat: p.beRongMat,
              ketCauMat: p.ketCauMat,
              loaiRanh: p.loaiRanh,
              bienBao: p.bienBao,
              cayXanh: p.cayXanh,
              heDuong: p.heDuong
            },
            proposedData: updated,
            reporterNote: note,
            photoDataUrl,
            lat: r.center[0],
            lng: r.center[1]
          })
        });
        if (res.ok) {
          await refreshRequestsAndBadges();
          showToast('📤 Đã gửi đề xuất! Chờ Tài khoản chủ phê duyệt.');
          selectRoute(r, false);
        } else {
          const err = await res.json().catch(() => ({}));
          showToast(err.error || 'Lỗi gửi phiếu');
        }
      }
    });
  };

  window.__cancelEditRoute = function () {
    if (state.selectedRoute) selectRoute(state.selectedRoute, false);
  };

  // =========================================================================
  // 7. House Detail, Asset Detail, Landmark Detail, Survey Form, Catalog & Stats
  // =========================================================================
  function openHouseSheet(hTuple, isCustom) {
    const lat = hTuple[0], lng = hTuple[1], num = hTuple[2];
    const roadName = isCustom
      ? (hTuple[5]?.road || 'Phường Chương Mỹ')
      : (state.housesDb.roads[hTuple[3]] || 'Phường Chương Mỹ');
    const catName = state.housesDb.categories[hTuple[4]] || 'Mặt đường';
    const gmaps = `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;

    layerGroups.HIGHLIGHT.clearLayers();
    L.circleMarker([lat, lng], {
      radius: 11,
      color: '#fb7185',
      fillColor: '#f43f5e',
      fillOpacity: 0.35,
      weight: 2.5
    }).addTo(layerGroups.HIGHLIGHT);

    const html = `
      <div class="sheet-header">
        <div>
          <span class="cat-badge badge-DUONG">🏠 HỒ SƠ SỐ NHÀ • ${escapeHtml(catName)}</span>
          <div class="sheet-title">Số nhà ${escapeHtml(String(num))} — ${escapeHtml(roadName)}</div>
          <div class="sheet-meta">Phường Chương Mỹ • GPS: ${lat.toFixed(6)}, ${lng.toFixed(6)}</div>
        </div>
        <button class="close-sheet-btn" onclick="window.__closeSheet()">✕</button>
      </div>

      <div class="action-row">
        <button class="btn" onclick="window.__flyToPoint(${lat}, ${lng}, 20)">🔍 Phóng sát mái nhà</button>
        <a class="btn btn-primary" href="${gmaps}" target="_blank" rel="noopener">🧭 Chỉ đường Google Maps</a>
      </div>

      <div class="infra-grid">
        <div class="infra-card">
          <div class="infra-card-title">📋 Thông tin định danh địa chỉ</div>
          <div class="kv-row"><span class="kv-label">Số nhà</span><span class="kv-val"><b>${escapeHtml(String(num))}</b></span></div>
          <div class="kv-row"><span class="kv-label">Thuộc tuyến / Khu vực</span><span class="kv-val">${escapeHtml(roadName)}</span></div>
          <div class="kv-row"><span class="kv-label">Vị trí tiếp giáp</span><span class="kv-val">${escapeHtml(catName)}</span></div>
          ${hTuple[5]?.owner ? `<div class="kv-row"><span class="kv-label">Chủ hộ / Đơn vị</span><span class="kv-val">${escapeHtml(hTuple[5].owner)}</span></div>` : ''}
          <div class="kv-row"><span class="kv-label">Nguồn dữ liệu</span><span class="kv-val">${isCustom ? 'Khảo sát bổ sung GPS' : 'Bình đồ số nhà VN-2000'}</span></div>
        </div>
      </div>
    `;
    showSheet(html);
  }

  function openLightSheet(l) {
    const isCab = l.kind === 'CABINET';
    const gmaps = `https://www.google.com/maps/dir/?api=1&destination=${l.lat},${l.lng}`;
    const stColor = l.statusCode === 'FAULT' ? '#ef4444' : l.statusCode === 'WARN' ? '#fb923c' : '#22c55e';

    layerGroups.HIGHLIGHT.clearLayers();
    L.circleMarker([l.lat, l.lng], {
      radius: 14,
      color: '#fde047',
      fillColor: '#facc15',
      fillOpacity: 0.3,
      weight: 2.5
    }).addTo(layerGroups.HIGHLIGHT);

    showSheet(`
      <div class="sheet-header">
        <div>
          <span class="cat-badge badge-DUONG">${isCab ? '⚡ TỦ ĐIỀU KHIỂN CHIẾU SÁNG' : '💡 CỘT ĐÈN CHIẾU SÁNG'} • ${escapeHtml(l.id)}</span>
          <div class="sheet-title">${escapeHtml(l.title)}</div>
          <div class="sheet-meta">${escapeHtml(l.routeName)} • ${escapeHtml(l.kmPos)} (${escapeHtml(l.side)})</div>
        </div>
        <button class="close-sheet-btn" onclick="window.__closeSheet()">✕</button>
      </div>

      <div class="infra-card" style="margin-bottom:12px;border-color:rgba(250,204,21,0.4);">
        <div class="kv-row"><span class="kv-label">Tình trạng hiện tại</span><span class="kv-val"><b style="color:${stColor};">${escapeHtml(l.status)}</b></span></div>
        <div class="kv-row"><span class="kv-label">${isCab ? 'Kết cấu tủ' : 'Loại cột & cần đèn'}</span><span class="kv-val">${escapeHtml(l.poleType)}</span></div>
        <div class="kv-row"><span class="kv-label">${isCab ? 'Phạm vi cấp nguồn' : 'Bộ đèn & công suất'}</span><span class="kv-val">${escapeHtml(l.lampType)}</span></div>
        <div class="kv-row"><span class="kv-label">${isCab ? 'Nguồn cấp' : 'Thuộc tủ điều khiển'}</span><span class="kv-val">${escapeHtml(l.cabinet)}</span></div>
        <div class="kv-row"><span class="kv-label">Chế độ vận hành</span><span class="kv-val">${escapeHtml(l.schedule)}</span></div>
        <div class="kv-row"><span class="kv-label">Tọa độ GPS</span><span class="kv-val">${l.lat.toFixed(6)}, ${l.lng.toFixed(6)}</span></div>
      </div>

      ${!isCab ? `
      <div style="font-size:11.5px;color:#94a3b8;margin-bottom:6px;font-weight:600;">
        ${state.authUser?.role === 'ADMIN'
          ? '👑 Cập nhật trực tiếp tình trạng bóng đèn:'
          : '👷 Báo cáo tình trạng cột đèn (Gửi chờ Tài khoản chủ duyệt):'}
      </div>
      <div class="action-row" style="margin-bottom:10px;">
        <button class="btn" style="min-width:85px;border-color:#22c55e66;" onclick="window.__setLightStatus('${escapeAttr(l.id)}','Đang sáng tốt','OK')">✅ Sáng tốt</button>
        <button class="btn" style="min-width:85px;border-color:#fb923c66;" onclick="window.__setLightStatus('${escapeAttr(l.id)}','Đèn chập chờn - Cần kiểm tra','WARN')">⚠️ Chập chờn</button>
        <button class="btn" style="min-width:85px;border-color:#ef444466;" onclick="window.__setLightStatus('${escapeAttr(l.id)}','Đèn tắt - Chờ thay bóng','FAULT')">❌ Hỏng/Tắt</button>
      </div>` : ''}

      <div class="action-row">
        <button class="btn" onclick="window.__flyToPoint(${l.lat}, ${l.lng}, 19)">🔍 Phóng sát cột đèn</button>
        <a class="btn btn-primary" href="${gmaps}" target="_blank" rel="noopener">🧭 Chỉ đường GPS</a>
      </div>
    `);
  }

  window.__setLightStatus = async function (lightId, status, statusCode) {
    if (!state.authUser) {
      openLoginSheet('Vui lòng đăng nhập để báo cáo hoặc cập nhật trạng thái đèn');
      return;
    }
    const light = getAllLights().find(x => x.id === lightId);
    if (!light) return;

    if (state.authUser.role === 'ADMIN') {
      const res = await apiFetch('/api/light-status', {
        method: 'POST',
        body: JSON.stringify({ lightId, status, statusCode })
      });
      if (res.ok) {
        state.overrides.lightStatus = state.overrides.lightStatus || {};
        state.overrides.lightStatus[lightId] = { status, statusCode };
        saveLocalOverrides();
        renderLightsLayer();
        const updated = getAllLights().find(x => x.id === lightId);
        if (updated) openLightSheet(updated);
        showToast(`👑 Đã cập nhật trực tiếp cột đèn ${lightId}!`);
      }
      return;
    }

    // REPORTER -> Show quick confirmation with optional camera photo before sending to Admin approval
    showSheet(`
      <div class="sheet-header">
        <div>
          <span class="cat-badge badge-DUONG">👷 BÁO CÁO TÌNH TRẠNG ĐÈN • ${escapeHtml(lightId)}</span>
          <div class="sheet-title">${escapeHtml(light.title)}</div>
          <div class="sheet-meta">${escapeHtml(light.routeName)} • ${escapeHtml(light.kmPos)}</div>
        </div>
        <button class="close-sheet-btn" onclick="window.__closeSheet()">✕</button>
      </div>
      <form id="formLightReport">
        <div class="infra-card" style="margin-bottom:10px;">
          <div class="kv-row"><span class="kv-label">Tình trạng hiện tại</span><span class="kv-val">${escapeHtml(light.status)}</span></div>
          <div class="kv-row"><span class="kv-label">Báo cáo mới</span><span class="kv-val"><b style="color:#fbbf24;">${escapeHtml(status)}</b></span></div>
        </div>
        <div class="form-group">
          <label>Ghi chú hiện trường</label>
          <input class="form-control" name="note" value="${escapeAttr(status)}" required />
        </div>
        <div class="form-group">
          <label>📷 Ảnh chụp cột đèn thực tế (tùy chọn)</label>
          <input class="form-control" type="file" accept="image/*" capture="environment" id="lightPhotoInput" />
        </div>
        <div class="action-row">
          <button type="button" class="btn" onclick="window.__closeSheet()">Hủy</button>
          <button type="submit" class="btn btn-primary">📤 Gửi chờ duyệt</button>
        </div>
      </form>
    `);

    document.getElementById('formLightReport').addEventListener('submit', async function (e) {
      e.preventDefault();
      const fd = new FormData(e.target);
      const photoEl = document.getElementById('lightPhotoInput');
      const photoDataUrl = photoEl?.files?.[0] ? await compressPhotoFile(photoEl.files[0]) : null;
      const res = await apiFetch('/api/requests/submit', {
        method: 'POST',
        body: JSON.stringify({
          targetType: 'STREETLIGHT',
          targetId: lightId,
          targetName: `${light.title} (${light.routeName})`,
          actionType: 'REPORT_STATUS',
          beforeData: { status: light.status, statusCode: light.statusCode },
          proposedData: { status, statusCode },
          reporterNote: String(fd.get('note') || status).trim(),
          photoDataUrl,
          lat: light.lat,
          lng: light.lng
        })
      });
      if (res.ok) {
        await refreshRequestsAndBadges();
        showToast(`📤 Đã gửi báo cáo cột đèn ${lightId} chờ Tài khoản chủ duyệt!`);
        openLightSheet(light);
      } else {
        const err = await res.json().catch(() => ({}));
        showToast(err.error || 'Lỗi gửi báo cáo');
      }
    });
  };

  function openAssetSheet(a) {
    const typeTitle = a.type === 'CAY_XANH' ? '🌳 CÂY XANH ĐÔ THỊ' : a.type === 'RANH_SU_CO' ? '💧 ĐIỂM THOÁT NƯỚC / HẠ TẦNG' : '🚸 BIỂN BÁO GIAO THÔNG';
    const gmaps = `https://www.google.com/maps/dir/?api=1&destination=${a.lat},${a.lng}`;
    const html = `
      <div class="sheet-header">
        <div>
          <span class="cat-badge badge-NGACH">${typeTitle}</span>
          <div class="sheet-title">${escapeHtml(a.title)}</div>
          <div class="sheet-meta">Tuyến: ${escapeHtml(a.routeName || 'Phường Chương Mỹ')}</div>
        </div>
        <button class="close-sheet-btn" onclick="window.__closeSheet()">✕</button>
      </div>
      <div class="infra-card" style="margin-bottom:12px;">
        <div class="kv-row"><span class="kv-label">Thông số kỹ thuật</span><span class="kv-val">${escapeHtml(a.spec || a.code || '-')}</span></div>
        <div class="kv-row"><span class="kv-label">Tình trạng</span><span class="kv-val">${escapeHtml(a.status || 'Tốt')}</span></div>
        <div class="kv-row"><span class="kv-label">Tọa độ GPS</span><span class="kv-val">${a.lat.toFixed(6)}, ${a.lng.toFixed(6)}</span></div>
      </div>
      <div class="action-row">
        <a class="btn btn-primary" href="${gmaps}" target="_blank" rel="noopener">🧭 Chỉ đường tới vị trí</a>
      </div>
    `;
    showSheet(html);
  }

  function openLandmarkSheet(lm) {
    const gmaps = `https://www.google.com/maps/dir/?api=1&destination=${lm.lat},${lm.lng}`;
    showSheet(`
      <div class="sheet-header">
        <div>
          <span class="cat-badge badge-NGO">🏛️ CÔNG TRÌNH / ĐỊA DANH PHƯỜNG CHƯƠNG MỸ</span>
          <div class="sheet-title">${escapeHtml(lm.name)}</div>
          <div class="sheet-meta">Tọa độ GPS: ${lm.lat.toFixed(6)}, ${lm.lng.toFixed(6)}</div>
        </div>
        <button class="close-sheet-btn" onclick="window.__closeSheet()">✕</button>
      </div>
      <div class="action-row">
        <button class="btn" onclick="window.__flyToPoint(${lm.lat}, ${lm.lng}, 19)">🔍 Phóng tới công trình</button>
        <a class="btn btn-primary" href="${gmaps}" target="_blank" rel="noopener">🧭 Mở Google Maps</a>
      </div>
    `);
  }

  function openSurveyForm(lat, lng, defaultRoad) {
    state.surveyMode = false;
    document.getElementById('surveyBanner').classList.add('hidden');
    if (!state.authUser) {
      openLoginSheet('Vui lòng đăng nhập để gửi khảo sát thực địa GPS');
      return;
    }
    const isAdmin = state.authUser.role === 'ADMIN';

    layerGroups.HIGHLIGHT.clearLayers();
    L.circleMarker([lat, lng], { radius: 9, color: '#22c55e', fillColor: '#10b981', fillOpacity: 0.5 }).addTo(layerGroups.HIGHLIGHT);

    showSheet(`
      <div class="sheet-header">
        <div>
          <span class="cat-badge badge-NGACH">${isAdmin ? '👑 CHỦ: THÊM TRỰC TIẾP GPS' : '👷 PHỤ: BÁO CÁO HIỆN TRƯỜNG CHỜ DUYỆT'}</span>
          <div class="sheet-title">Ghi nhận Hạ tầng / Số nhà mới</div>
          <div class="sheet-meta">Tọa độ: ${lat.toFixed(6)}, ${lng.toFixed(6)}</div>
        </div>
        <button class="close-sheet-btn" onclick="window.__closeSheet()">✕</button>
      </div>

      <form id="formSurvey">
        <div class="form-group">
          <label>Loại đối tượng khảo sát</label>
          <select class="form-control" name="surveyKind" id="surveyKindSelect">
            <option value="DEN_CHIEU_SANG">💡 Cột đèn chiếu sáng công cộng</option>
            <option value="BIEN_BAO">🚸 Biển báo giao thông / Biển tên đường, ngõ</option>
            <option value="CAY_XANH">🌳 Cây xanh đô thị</option>
            <option value="RANH_SU_CO">💧 Hố ga / Điểm hư hỏng rãnh thoát nước, mặt đường</option>
            <option value="HOUSE">🏠 Cấp bổ sung Số nhà mới</option>
          </select>
        </div>
        <div class="form-group">
          <label id="lblTitleOrNum">Tên biển báo / Chủng loại cây / Nội dung</label>
          <input class="form-control" name="title" placeholder="VD: Biển tên Ngõ 18 Lê Ngô Cát / Hố ga vỡ nắp" required />
        </div>
        <div class="form-group">
          <label>Thuộc tuyến đường / ngõ</label>
          <input class="form-control" name="routeName" value="${escapeAttr(defaultRoad || 'Phường Chương Mỹ')}" required />
        </div>
        <div class="form-row-2">
          <div class="form-group">
            <label>Thông số / Chủ hộ</label>
            <input class="form-control" name="spec" placeholder="VD: Cột D76 / B400xH500" />
          </div>
          <div class="form-group">
            <label>Hiện trạng</label>
            <input class="form-control" name="status" value="${isAdmin ? 'Tốt' : 'Cần kiểm tra / xử lý'}" />
          </div>
        </div>
        ${!isAdmin ? `
        <div class="form-group">
          <label>📷 Ảnh chụp hiện trường (tùy chọn)</label>
          <input class="form-control" type="file" accept="image/*" capture="environment" id="surveyPhotoInput" />
        </div>` : ''}
        <div class="action-row">
          <button type="submit" class="btn btn-primary">${isAdmin ? '💾 Lưu thẳng vào bản đồ chung' : '📤 Gửi Tài khoản chủ phê duyệt'}</button>
        </div>
      </form>
    `);

    const sel = document.getElementById('surveyKindSelect');
    sel.addEventListener('change', function () {
      document.getElementById('lblTitleOrNum').textContent =
        sel.value === 'HOUSE' ? 'Số nhà mới (VD: 42A, 15/3)' : 'Tên biển báo / Chủng loại cây / Nội dung';
    });

    document.getElementById('formSurvey').addEventListener('submit', async function (e) {
      e.preventDefault();
      const fd = new FormData(e.target);
      const kindVal = fd.get('surveyKind');
      const payload =
        kindVal === 'HOUSE'
          ? {
              kind: 'HOUSE',
              number: fd.get('title'),
              road: fd.get('routeName'),
              owner: fd.get('spec'),
              note: fd.get('status'),
              category: 0,
              lat,
              lng
            }
          : {
              kind: 'ASSET',
              type: kindVal,
              title: fd.get('title'),
              routeName: fd.get('routeName'),
              spec: fd.get('spec'),
              status: fd.get('status'),
              lat,
              lng
            };

      if (isAdmin) {
        const res = await apiFetch('/api/add-survey', {
          method: 'POST',
          body: JSON.stringify(payload)
        });
        if (res.ok) {
          const json = await res.json();
          if (kindVal === 'HOUSE') {
            state.overrides.addedHouses.push(json.item);
            map.setView([lat, lng], Math.max(map.getZoom(), 18));
            houseCanvas.redraw();
          } else {
            state.overrides.addedAssets.push(json.item);
            renderAssetsLayer();
            renderLightsLayer();
          }
          saveLocalOverrides();
          showToast('👑 Đã thêm trực tiếp lên bản đồ chung!');
          window.__closeSheet();
          setActiveNav('map');
        }
      } else {
        const photoEl = document.getElementById('surveyPhotoInput');
        const photoDataUrl = photoEl?.files?.[0] ? await compressPhotoFile(photoEl.files[0]) : null;
        const res = await apiFetch('/api/requests/submit', {
          method: 'POST',
          body: JSON.stringify({
            targetType: kindVal === 'HOUSE' ? 'HOUSE' : 'ASSET',
            targetId: 'NEW',
            targetName: `${fd.get('title')} (${fd.get('routeName')})`,
            actionType: 'ADD_NEW',
            beforeData: null,
            proposedData: payload,
            reporterNote: String(fd.get('status') || '').trim(),
            photoDataUrl,
            lat,
            lng
          })
        });
        if (res.ok) {
          await refreshRequestsAndBadges();
          showToast('📤 Đã gửi điểm khảo sát! Chờ Tài khoản chủ phê duyệt.');
          window.__closeSheet();
          setActiveNav('map');
        }
      }
    });
  }

  function openRoutesCatalogSheet(filterCat) {
    state.catalogFilter = filterCat || state.catalogFilter || 'ALL';
    if (!state.db) return;

    const filtered = state.db.routes.filter(r => state.catalogFilter === 'ALL' || r.cat === state.catalogFilter);
    const topItems = filtered.slice(0, 80);

    const listHtml = topItems
      .map(r => {
        const p = getRouteFullProfile(r);
        return `
          <div class="route-list-item" onclick="window.__pickRouteById('${r.id}')">
            <div>
              <span class="cat-badge badge-${r.cat}" style="margin-bottom:3px;">${CAT_LABELS[r.cat]}</span>
              <div style="font-size:13.5px;font-weight:700;color:#f8fafc;">${escapeHtml(p.tenTuyen)}</div>
              <div style="font-size:11.5px;color:#94a3b8;margin-top:2px;">
                Dài ${r.len}m • Rộng ${r.cadWidth ? r.cadWidth.label + 'm' : p.beRongMat + 'm'} • ${escapeHtml(p.ketCauMat.slice(0, 32))}...
              </div>
            </div>
            <span style="color:#38bdf8;font-weight:800;">›</span>
          </div>
        `;
      })
      .join('');

    showSheet(`
      <div class="sheet-header">
        <div>
          <div class="sheet-title">📚 Danh mục Tuyến giao thông (${filtered.length})</div>
          <div class="sheet-meta">Chạm vào tuyến bất kỳ để xem mặt cắt & 7 mục hạ tầng</div>
        </div>
        <button class="close-sheet-btn" onclick="window.__closeSheet()">✕</button>
      </div>
      <div class="filter-tabs">
        <button class="ftab ${state.catalogFilter === 'ALL' ? 'active' : ''}" onclick="window.__filterCatalog('ALL')">Tất cả (${state.db.routes.length})</button>
        <button class="ftab ${state.catalogFilter === 'DUONG' ? 'active' : ''}" onclick="window.__filterCatalog('DUONG')">Đường (${state.db.meta.counts.duong})</button>
        <button class="ftab ${state.catalogFilter === 'NGO' ? 'active' : ''}" onclick="window.__filterCatalog('NGO')">Ngõ (${state.db.meta.counts.ngo})</button>
        <button class="ftab ${state.catalogFilter === 'NGACH' ? 'active' : ''}" onclick="window.__filterCatalog('NGACH')">Ngách (${state.db.meta.counts.ngach})</button>
        <button class="ftab ${state.catalogFilter === 'HEM' ? 'active' : ''}" onclick="window.__filterCatalog('HEM')">Hẻm (${state.db.meta.counts.hem})</button>
      </div>
      <div>${listHtml}</div>
    `);
  }

  window.__filterCatalog = function (cat) {
    openRoutesCatalogSheet(cat);
  };

  window.__pickRouteById = function (id) {
    const r = state.db.routes.find(x => x.id === id);
    if (r) {
      setActiveNav('map');
      selectRoute(r, true);
    }
  };

  function openStatsSheet() {
    if (!state.db) return;
    let kmDuong = 0, kmNgo = 0, kmNgach = 0, kmHem = 0;
    for (const r of state.db.routes) {
      if (r.cat === 'DUONG') kmDuong += r.len;
      else if (r.cat === 'NGO') kmNgo += r.len;
      else if (r.cat === 'NGACH') kmNgach += r.len;
      else kmHem += r.len;
    }
    const totalHouses = state.db.meta.counts.houses + (state.overrides.addedHouses?.length || 0);
    const totalAssets = state.db.assets.length + (state.overrides.addedAssets?.length || 0);
    const exTot = state.db.meta.excelTotals;
    const excelBlock = exTot
      ? `
      <div class="infra-card" style="margin-bottom:12px;border-color:rgba(52,211,153,0.4);">
        <div class="infra-card-title">📋 Tổng hợp theo Bảng thống kê Excel (Thẩm định)</div>
        <div class="kv-row"><span class="kv-label">Tuyến đường chính thống kê</span><span class="kv-val"><b>${exTot.roads} tuyến</b></span></div>
        <div class="kv-row"><span class="kv-label">Tổng số Ngõ / Biển ngõ</span><span class="kv-val">${exTot.ngo} ngõ • ${exTot.bienNgo} biển</span></div>
        <div class="kv-row"><span class="kv-label">Tổng số Ngách / Biển ngách</span><span class="kv-val">${exTot.ngach} ngách • ${exTot.bienNgach} biển</span></div>
        <div class="kv-row"><span class="kv-label">Tổng số Hẻm, Xẹt / Biển</span><span class="kv-val">${exTot.hem} hẻm • ${exTot.bienHem} biển</span></div>
        <div class="kv-row"><span class="kv-label">Tổng cộng ngõ-ngách-hẻm / Biển</span><span class="kv-val"><b>${exTot.totalSubRoutes.toLocaleString('vi-VN')} tuyến • ${exTot.totalSigns.toLocaleString('vi-VN')} biển</b></span></div>
      </div>`
      : '';

    showSheet(`
      <div class="sheet-header">
        <div>
          <span class="cat-badge badge-DUONG">📊 BÁO CÁO TỔNG HỢP ĐÔ THỊ</span>
          <div class="sheet-title">Thống kê Hạ tầng Phường Chương Mỹ</div>
          <div class="sheet-meta">Đồng bộ từ bản vẽ tổng hợp bình đồ VN-2000</div>
        </div>
        <button class="close-sheet-btn" onclick="window.__closeSheet()">✕</button>
      </div>

      <div class="stat-cards">
        <div class="stat-card">
          <div class="stat-num" style="color:#fb7185;">${totalHouses.toLocaleString('vi-VN')}</div>
          <div class="stat-lbl">Tổng số nhà quản lý</div>
        </div>
        <div class="stat-card">
          <div class="stat-num" style="color:#f59e0b;">${((kmDuong + kmNgo + kmNgach + kmHem) / 1000).toFixed(1)} km</div>
          <div class="stat-lbl">Tổng chiều dài mạng lưới</div>
        </div>
        <div class="stat-card">
          <div class="stat-num" style="color:#38bdf8;">${state.db.routes.length.toLocaleString('vi-VN')}</div>
          <div class="stat-lbl">Đoạn Đường / Ngõ / Ngách / Hẻm</div>
        </div>
        <div class="stat-card">
          <div class="stat-num" style="color:#34d399;">${totalAssets + state.db.landmarks.length}</div>
          <div class="stat-lbl">Biển báo, Cây xanh & Địa danh</div>
        </div>
      </div>

      ${excelBlock}
      <div class="infra-card" style="margin-bottom:12px;">
        <div class="infra-card-title">📏 Chi tiết chiều dài theo phân cấp kỹ thuật (Bình đồ CAD)</div>
        <div class="kv-row"><span class="kv-label">Đường chính (${state.db.meta.counts.duong} đoạn tuyến)</span><span class="kv-val">${(kmDuong / 1000).toFixed(2)} km</span></div>
        <div class="kv-row"><span class="kv-label">Tuyến Ngõ (${state.db.meta.counts.ngo} tuyến)</span><span class="kv-val">${(kmNgo / 1000).toFixed(2)} km</span></div>
        <div class="kv-row"><span class="kv-label">Tuyến Ngách (${state.db.meta.counts.ngach} tuyến)</span><span class="kv-val">${(kmNgach / 1000).toFixed(2)} km</span></div>
        <div class="kv-row"><span class="kv-label">Tuyến Hẻm (${state.db.meta.counts.hem} tuyến)</span><span class="kv-val">${(kmHem / 1000).toFixed(2)} km</span></div>
      </div>

      <div class="action-row">
        <a class="btn btn-primary" href="./Bang_thong_ke_tuyen_duong_chieu_rong_Chuong_My.xlsx" download>📊 Tải Excel (.xlsx) đã đo chiều rộng CAD</a>
        <button class="btn" onclick="window.__exportCsvReport()">📥 Xuất CSV</button>
      </div>
    `);
  }

  window.__exportCsvReport = function () {
    if (!state.db) return;
    const rows = [
      ['Mã tuyến', 'Tên tuyến', 'Phân cấp', 'Chiều dài (m)', 'Chiều rộng đo CAD (m)', 'Rộng nền TB (m)', 'Rộng mặt TB (m)', 'Kết cấu mặt đường', 'Rãnh thoát nước', 'Biển báo', 'Cây xanh', 'Hè đường']
    ];
    for (const r of state.db.routes) {
      const p = getRouteFullProfile(r);
      rows.push([
        r.id,
        p.tenTuyen,
        CAT_LABELS[r.cat],
        r.len,
        r.cadWidth ? r.cadWidth.label : p.beRongNen,
        p.beRongNen,
        p.beRongMat,
        p.ketCauMat,
        p.loaiRanh,
        p.bienBao,
        p.cayXanh,
        p.heDuong
      ]);
    }
    const csv = '\uFEFF' + rows.map(row => row.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    if (window.AndroidBridge && typeof window.AndroidBridge.saveCsvFile === 'function') {
      window.AndroidBridge.saveCsvFile('Bao_cao_tuyen_duong_Phuong_Chuong_My.csv', csv);
      return;
    }
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'Bao_cao_tuyen_duong_Phuong_Chuong_My.csv';
    a.click();
    URL.revokeObjectURL(url);
    showToast('Đã xuất file Excel/CSV danh mục tuyến đường!');
  };

  // =========================================================================
  // 8. Smart Instant Search (Routes, Landmarks & 25,783 House Numbers)
  // =========================================================================
  function normVi(s) {
    return String(s || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .trim();
  }

  const searchInput = document.getElementById('searchInput');
  const searchResults = document.getElementById('searchResults');
  const btnClearSearch = document.getElementById('btnClearSearch');

  searchInput.addEventListener('input', function () {
    const qRaw = searchInput.value.trim();
    btnClearSearch.classList.toggle('hidden', !qRaw);
    if (!qRaw || !state.db) {
      searchResults.classList.add('hidden');
      return;
    }

    const q = normVi(qRaw);
    const hits = [];

    // 1. Search Routes
    const seenRouteNames = new Set();
    for (const r of state.db.routes) {
      const pName = state.overrides.routes[r.id]?.tenTuyen || r.name;
      if (normVi(pName).includes(q) || normVi(r.id).includes(q)) {
        const dedupKey = r.cat + '|' + pName;
        if (r.cat === 'DUONG' && seenRouteNames.has(dedupKey)) continue;
        seenRouteNames.add(dedupKey);
        hits.push({
          kind: 'ROUTE',
          title: pName,
          sub: `${CAT_LABELS[r.cat]} • Dài ${r.len}m • ${r.area}`,
          tag: CAT_LABELS[r.cat],
          tagColor: CAT_COLORS[r.cat],
          route: r
        });
        if (hits.length >= 8) break;
      }
    }

    // 2. Search Landmarks
    for (const lm of state.db.landmarks) {
      if (normVi(lm.name).includes(q)) {
        hits.push({
          kind: 'LANDMARK',
          title: lm.name,
          sub: 'Công trình / Địa danh Phường Chương Mỹ',
          tag: 'Địa danh',
          tagColor: '#60a5fa',
          lm
        });
        if (hits.length >= 12) break;
      }
    }

    // 3. Search 25,783 House Numbers (supports e.g. "105 yen khe", "42 le ngo cat", or "479")
    if (state.housesDb) {
      const tokens = q.split(/\s+/);
      const numTok = tokens[0];
      const roadTok = tokens.slice(1).join(' ');
      const items = state.housesDb.items;
      const roadsNorm = state.housesDb._roadsNorm || (state.housesDb._roadsNorm = state.housesDb.roads.map(normVi));

      for (let i = 0; i < items.length && hits.length < 22; i++) {
        const h = items[i];
        const hNumNorm = normVi(h[2]);
        const rNorm = roadsNorm[h[3]] || '';
        const match = roadTok
          ? (hNumNorm === numTok || hNumNorm.startsWith(numTok)) && rNorm.includes(roadTok)
          : hNumNorm === q;
        if (match) {
          hits.push({
            kind: 'HOUSE',
            title: `Số nhà ${h[2]} — ${state.housesDb.roads[h[3]]}`,
            sub: `${state.housesDb.categories[h[4]]} • Phường Chương Mỹ`,
            tag: 'Số nhà',
            tagColor: '#fb7185',
            house: h
          });
        }
      }
    }

    if (hits.length === 0) {
      searchResults.innerHTML = `<div style="padding:10px;font-size:12px;color:#94a3b8;">Không tìm thấy kết quả phù hợp cho "${escapeHtml(qRaw)}"</div>`;
    } else {
      searchResults.innerHTML = hits
        .map(
          (h, idx) => `
          <div class="sr-item" data-idx="${idx}">
            <div>
              <div class="sr-main">${escapeHtml(h.title)}</div>
              <div class="sr-sub">${escapeHtml(h.sub)}</div>
            </div>
            <span class="sr-tag" style="background:${h.tagColor}26;color:${h.tagColor};border:1px solid ${h.tagColor}66;">${h.tag}</span>
          </div>
        `
        )
        .join('');

      searchResults.querySelectorAll('.sr-item').forEach(el => {
        el.addEventListener('click', function () {
          const item = hits[Number(el.dataset.idx)];
          searchResults.classList.add('hidden');
          if (item.kind === 'ROUTE') {
            selectRoute(item.route, true);
          } else if (item.kind === 'LANDMARK') {
            map.flyTo([item.lm.lat, item.lm.lng], 18, { duration: 0.6 });
            openLandmarkSheet(item.lm);
          } else if (item.kind === 'HOUSE') {
            map.flyTo([item.house[0], item.house[1]], 20, { duration: 0.65 });
            openHouseSheet(item.house, false);
          }
        });
      });
    }
    searchResults.classList.remove('hidden');
  });

  btnClearSearch.addEventListener('click', function () {
    searchInput.value = '';
    btnClearSearch.classList.add('hidden');
    searchResults.classList.add('hidden');
  });

  // =========================================================================
  // 9. UI Controls, Layer Chips, Basemap Switcher & Bottom Tabs
  // =========================================================================
  document.querySelectorAll('#layerChips .chip').forEach(btn => {
    btn.addEventListener('click', function () {
      const key = btn.dataset.layer;
      state.layersVisible[key] = !state.layersVisible[key];
      btn.classList.toggle('active', state.layersVisible[key]);
      updateZoomDependentVisibility();
      houseCanvas.redraw();
    });
  });

  document.getElementById('btnAccount').addEventListener('click', function () {
    if (state.authUser) openAccountSheet();
    else openLoginSheet();
  });

  document.getElementById('btnBasemap').addEventListener('click', function () {
    document.getElementById('basemapMenu').classList.toggle('hidden');
  });

  document.querySelectorAll('.bm-option').forEach(btn => {
    btn.addEventListener('click', function () {
      const key = btn.dataset.bm;
      if (basemaps[key] && activeBasemap !== basemaps[key]) {
        map.removeLayer(activeBasemap);
        activeBasemap = basemaps[key];
        activeBasemap.addTo(map);
      }
      document.querySelectorAll('.bm-option').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById('basemapMenu').classList.add('hidden');
    });
  });

  document.getElementById('btnHomeExtent').addEventListener('click', function () {
    map.flyTo([20.9228, 105.7024], 15, { duration: 0.6 });
  });

  document.getElementById('btnMyLocation').addEventListener('click', function () {
    if (!navigator.geolocation) {
      showToast('Thiết bị không hỗ trợ GPS');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      pos => {
        const { latitude, longitude } = pos.coords;
        L.circleMarker([latitude, longitude], {
          radius: 8,
          color: '#fff',
          fillColor: '#2563eb',
          fillOpacity: 1,
          weight: 2.5
        })
          .addTo(layerGroups.HIGHLIGHT)
          .bindPopup('Vị trí GPS của bạn')
          .openPopup();
        map.flyTo([latitude, longitude], 18, { duration: 0.6 });
      },
      () => showToast('Không thể lấy vị trí GPS (hãy cấp quyền định vị)')
    );
  });

  document.getElementById('btnCancelSurvey').addEventListener('click', function () {
    state.surveyMode = false;
    document.getElementById('surveyBanner').classList.add('hidden');
    setActiveNav('map');
  });

  document.querySelectorAll('.bottom-nav .nav-item').forEach(btn => {
    btn.addEventListener('click', function () {
      const tab = btn.dataset.tab;
      setActiveNav(tab);
      if (tab === 'map') {
        state.surveyMode = false;
        document.getElementById('surveyBanner').classList.add('hidden');
        window.__closeSheet();
      } else if (tab === 'routes') {
        state.surveyMode = false;
        document.getElementById('surveyBanner').classList.add('hidden');
        openRoutesCatalogSheet('ALL');
      } else if (tab === 'survey') {
        if (!state.authUser) {
          openLoginSheet('Vui lòng đăng nhập để thêm điểm khảo sát GPS');
          setActiveNav('map');
          return;
        }
        window.__closeSheet();
        state.surveyMode = true;
        document.getElementById('surveyBanner').classList.remove('hidden');
        showToast('Chạm vào vị trí bất kỳ trên bản đồ để thêm điểm khảo sát!');
      } else if (tab === 'approvals') {
        state.surveyMode = false;
        document.getElementById('surveyBanner').classList.add('hidden');
        if (!state.authUser) {
          openLoginSheet('Đăng nhập Tài khoản Chủ hoặc Phụ để xem phiếu duyệt');
          setActiveNav('map');
          return;
        }
        openApprovalsSheet(state.authUser.role === 'ADMIN' ? 'PENDING' : 'ALL');
      } else if (tab === 'stats') {
        state.surveyMode = false;
        document.getElementById('surveyBanner').classList.add('hidden');
        openStatsSheet();
      }
    });
  });

  function setActiveNav(tab) {
    document.querySelectorAll('.bottom-nav .nav-item').forEach(b => {
      b.classList.toggle('active', b.dataset.tab === tab);
    });
  }

  function showSheet(innerHtml) {
    const sheet = document.getElementById('bottomSheet');
    const content = document.getElementById('sheetContent');
    content.innerHTML = innerHtml;
    sheet.classList.remove('hidden');
  }

  window.__closeSheet = function () {
    document.getElementById('bottomSheet').classList.add('hidden');
    layerGroups.HIGHLIGHT.clearLayers();
  };

  window.__flyToPoint = function (lat, lng, z) {
    map.flyTo([lat, lng], z || 19, { duration: 0.55 });
  };

  document.getElementById('sheetDragHandle').addEventListener('click', window.__closeSheet);

  function showToast(msg) {
    const t = document.getElementById('toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => t.classList.add('hidden'), 2800);
  }

  function escapeHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function escapeAttr(s) {
    return escapeHtml(s).replace(/'/g, '&#39;');
  }

  const LS_KEY = 'chuong_my_gis_overrides_v1';
  function loadLocalOverrides() {
    try {
      const raw = localStorage.getItem(LS_KEY);
      return raw ? JSON.parse(raw) : { routes: {}, addedAssets: [], addedHouses: [], lightStatus: {} };
    } catch {
      return { routes: {}, addedAssets: [], addedHouses: [], lightStatus: {} };
    }
  }
  function saveLocalOverrides() {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(state.overrides));
    } catch {}
  }

  async function fetchJsonWithFallback(primaryUrl, fallbackUrl) {
    try {
      const r = await fetch(primaryUrl);
      if (r.ok && (r.headers.get('content-type') || '').includes('json')) return await r.json();
    } catch {}
    const r2 = await fetch(fallbackUrl);
    return await r2.json();
  }

  // =========================================================================
  // 10. Auth, Maker-Checker Approval Workflow, Photo Compression & User Admin
  // =========================================================================
  const API_BASE = (() => {
    const saved = localStorage.getItem('chuong_my_api_base');
    if (saved) return saved.replace(/\/+$/, '');
    const h = window.location.hostname || '';
    if (h === 'appassets.androidplatform.net' || window.location.protocol === 'capacitor:' || window.location.protocol === 'ionic:') {
      return 'https://bando-chuongmy.netlify.app';
    }
    if (window.GIS_CLOUD_URL) return String(window.GIS_CLOUD_URL).replace(/\/+$/, '');
    return '';
  })();

  function apiUrl(p) {
    return API_BASE ? API_BASE + p : p;
  }

  async function apiFetch(url, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    if (opts.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    if (state.authToken) headers['Authorization'] = `Bearer ${state.authToken}`;
    return fetch(apiUrl(url), { ...opts, headers });
  }

  function compressPhotoFile(file) {
    return new Promise(resolve => {
      const reader = new FileReader();
      reader.onload = ev => {
        const img = new Image();
        img.onload = () => {
          const maxDim = 900;
          let w = img.width, h = img.height;
          if (w > maxDim || h > maxDim) {
            if (w > h) { h = Math.round((h * maxDim) / w); w = maxDim; }
            else { w = Math.round((w * maxDim) / h); h = maxDim; }
          }
          const c = document.createElement('canvas');
          c.width = w; c.height = h;
          c.getContext('2d').drawImage(img, 0, 0, w, h);
          resolve(c.toDataURL('image/jpeg', 0.72));
        };
        img.onerror = () => resolve(null);
        img.src = ev.target.result;
      };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    });
  }

  function updateAuthBadgeUI() {
    const pill = document.getElementById('accountPillText');
    const btn = document.getElementById('btnAccount');
    const hBadge = document.getElementById('headerPendingBadge');
    const nBadge = document.getElementById('navPendingBadge');
    const nLabel = document.getElementById('navApprovalsLabel');

    btn.classList.remove('role-admin', 'role-reporter');
    if (!state.authUser) {
      pill.textContent = '👤 Đăng nhập';
      hBadge.classList.add('hidden');
      nBadge.classList.add('hidden');
      nLabel.textContent = 'Duyệt';
      return;
    }

    const isAdmin = state.authUser.role === 'ADMIN';
    btn.classList.add(isAdmin ? 'role-admin' : 'role-reporter');
    pill.textContent = isAdmin ? `👑 ${state.authUser.username}` : `👷 ${state.authUser.username}`;
    nLabel.textContent = isAdmin ? 'Duyệt' : 'Phiếu gửi';

    const showBadge = isAdmin && state.pendingCount > 0;
    hBadge.textContent = state.pendingCount;
    nBadge.textContent = state.pendingCount;
    hBadge.classList.toggle('hidden', !showBadge);
    nBadge.classList.toggle('hidden', !showBadge);
  }

  function renderPendingPinsLayer() {
    layerGroups.PENDING_PINS.clearLayers();
    if (!state.requests || !state.requests.length) return;
    for (const r of state.requests) {
      if (r.status !== 'PENDING' || !r.lat || !r.lng) continue;
      const m = L.circleMarker([r.lat, r.lng], {
        radius: 9,
        color: '#f59e0b',
        fillColor: '#fbbf24',
        fillOpacity: 0.35,
        weight: 2.2,
        dashArray: '4,3',
        renderer: canvasRenderer
      });
      m.bindTooltip(`⏳ Chờ duyệt: ${escapeHtml(r.targetName)}`, { direction: 'top', className: 'landmark-label' });
      m.on('click', ev => {
        L.DomEvent.stopPropagation(ev);
        openRequestDetailSheet(r.id);
      });
      layerGroups.PENDING_PINS.addLayer(m);
    }
  }

  async function refreshRequestsAndBadges() {
    if (!state.authToken) {
      state.requests = [];
      state.pendingCount = 0;
      updateAuthBadgeUI();
      renderPendingPinsLayer();
      return;
    }
    try {
      const res = await apiFetch('/api/requests');
      if (res.ok) {
        const data = await res.json();
        state.requests = data.requests || [];
        state.pendingCount = data.pendingCount || 0;
      }
    } catch {}
    updateAuthBadgeUI();
    renderPendingPinsLayer();
  }

  function openLoginSheet(hintText) {
    showSheet(`
      <div class="sheet-header">
        <div>
          <span class="cat-badge badge-DUONG">🔐 ĐĂNG NHẬP HỆ THỐNG GIS PHƯỜNG CHƯƠNG MỸ</span>
          <div class="sheet-title">Phân quyền Tài khoản Chủ & Tài khoản Phụ</div>
          ${hintText ? `<div class="sheet-meta" style="color:#fbbf24;">${escapeHtml(hintText)}</div>` : ''}
        </div>
        <button class="close-sheet-btn" onclick="window.__closeSheet()">✕</button>
      </div>

      <form id="formLogin">
        <div class="form-group">
          <label>Tên đăng nhập</label>
          <input class="form-control" name="username" id="loginUser" placeholder="VD: admin hoặc canbo1" required />
        </div>
        <div class="form-group">
          <label>Mật khẩu</label>
          <input class="form-control" type="password" name="password" id="loginPass" placeholder="Nhập mật khẩu" required />
        </div>
        <div class="action-row">
          <button type="submit" class="btn btn-primary">🔓 Đăng nhập</button>
        </div>
      </form>

      <div class="infra-card" style="margin-top:10px;">
        <div class="infra-card-title">⚡ Chọn nhanh tài khoản Demo (1 chạm)</div>
        <button type="button" class="demo-quick-btn" onclick="window.__quickLogin('admin','chuongmy@2026')">
          👑 <b>Tài khoản Chủ (admin)</b> — Quản lý user, duyệt báo cáo & cập nhật dữ liệu chung
        </button>
        <button type="button" class="demo-quick-btn" onclick="window.__quickLogin('canbo1','123456')">
          👷 <b>Tài khoản Phụ 1 (canbo1)</b> — Nguyễn Văn An (Báo cáo hiện trường chờ duyệt)
        </button>
        <button type="button" class="demo-quick-btn" onclick="window.__quickLogin('canbo2','123456')">
          👷 <b>Tài khoản Phụ 2 (canbo2)</b> — Trần Thị Bình (Tổ trưởng TDP)
        </button>
      </div>
    `);

    document.getElementById('formLogin').addEventListener('submit', async e => {
      e.preventDefault();
      const fd = new FormData(e.target);
      await performLogin(fd.get('username'), fd.get('password'));
    });
  }

  window.__quickLogin = async function (u, p) {
    await performLogin(u, p);
  };

  async function performLogin(username, password) {
    try {
      const res = await fetch(apiUrl('/api/auth/login'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || 'Đăng nhập thất bại');
        return;
      }
      state.authToken = data.token;
      state.authUser = data.user;
      state.pendingCount = data.pendingCount || 0;
      localStorage.setItem('chuong_my_gis_token', data.token);
      await refreshRequestsAndBadges();
      showToast(`Xin chào ${data.user.fullName}!`);
      window.__closeSheet();
    } catch {
      showToast('Không kết nối được máy chủ xác thực');
    }
  }

  function openAccountSheet() {
    const u = state.authUser;
    if (!u) return openLoginSheet();
    const isAdmin = u.role === 'ADMIN';
    showSheet(`
      <div class="sheet-header">
        <div>
          <span class="cat-badge ${isAdmin ? 'badge-DUONG' : 'badge-NGACH'}">${isAdmin ? '👑 TÀI KHOẢN CHỦ (QUẢN TRỊ)' : '👷 TÀI KHOẢN PHỤ (HIỆN TRƯỜNG)'}</span>
          <div class="sheet-title">${escapeHtml(u.fullName)}</div>
          <div class="sheet-meta">Tài khoản: <b>${escapeHtml(u.username)}</b> • ${escapeHtml(u.assignedArea || 'Phường Chương Mỹ')}</div>
        </div>
        <button class="close-sheet-btn" onclick="window.__closeSheet()">✕</button>
      </div>

      <div class="infra-card" style="margin-bottom:12px;">
        <div class="kv-row"><span class="kv-label">Quyền hạn</span><span class="kv-val">${isAdmin ? 'Toàn quyền + Phê duyệt dữ liệu chung' : 'Báo cáo tình trạng & Đề xuất chờ duyệt'}</span></div>
        <div class="kv-row"><span class="kv-label">Số điện thoại</span><span class="kv-val">${escapeHtml(u.phone || '-')}</span></div>
        <div class="kv-row"><span class="kv-label">Phiếu đang chờ duyệt</span><span class="kv-val"><b>${state.pendingCount} phiếu</b></span></div>
      </div>

      <div class="action-row">
        <button class="btn btn-primary" onclick="window.__openApprovalsFromAccount()">🔔 ${isAdmin ? `Duyệt báo cáo (${state.pendingCount})` : 'Phiếu đã gửi'}</button>
        ${isAdmin ? `<button class="btn" onclick="window.__openUserMgmt()">👥 Quản lý Tài khoản phụ</button>` : ''}
      </div>
      <div class="action-row">
        ${isAdmin ? `<button class="btn" onclick="window.__openAuditLogs()">📜 Nhật ký biến động</button>` : ''}
        <button class="btn" style="border-color:#ef444466;color:#fca5a5;" onclick="window.__logout()">🚪 Đăng xuất</button>
      </div>
    `);
  }

  window.__openApprovalsFromAccount = () => {
    setActiveNav('approvals');
    openApprovalsSheet(state.authUser?.role === 'ADMIN' ? 'PENDING' : 'ALL');
  };
  window.__openUserMgmt = () => openUserManagementSheet();
  window.__openAuditLogs = () => openAuditLogsSheet();
  window.__logout = () => {
    state.authToken = '';
    state.authUser = null;
    state.requests = [];
    state.pendingCount = 0;
    localStorage.removeItem('chuong_my_gis_token');
    updateAuthBadgeUI();
    renderPendingPinsLayer();
    window.__closeSheet();
    showToast('Đã đăng xuất tài khoản');
  };

  async function openApprovalsSheet(filter) {
    state.approvalFilter = filter || state.approvalFilter || 'PENDING';
    await refreshRequestsAndBadges();
    const isAdmin = state.authUser?.role === 'ADMIN';
    const list = state.requests.filter(r => state.approvalFilter === 'ALL' || r.status === state.approvalFilter);
    const stLabel = { PENDING: '⏳ Chờ duyệt', APPROVED: '✅ Đã duyệt', REJECTED: '❌ Từ chối' };

    const itemsHtml = list.length === 0
      ? `<div style="padding:18px;text-align:center;color:#94a3b8;font-size:12.5px;">Không có phiếu nào ở trạng thái này.</div>`
      : list.map(r => `
        <div class="route-list-item" onclick="window.__openReqDetail('${escapeAttr(r.id)}')">
          <div>
            <span class="status-pill st-${r.status}">${stLabel[r.status] || r.status}</span>
            <span style="font-size:10.5px;color:#94a3b8;margin-left:6px;">${escapeHtml(r.id)}</span>
            <div style="font-size:13px;font-weight:700;color:#f8fafc;margin-top:4px;">${escapeHtml(r.targetName)}</div>
            <div style="font-size:11px;color:#94a3b8;margin-top:2px;">
              👤 ${escapeHtml(r.submittedByName)} • ${new Date(r.submittedAt).toLocaleString('vi-VN')}
            </div>
            ${r.reporterNote ? `<div style="font-size:11.5px;color:#fde68a;margin-top:3px;">"${escapeHtml(r.reporterNote)}"</div>` : ''}
          </div>
          <span style="color:#38bdf8;font-weight:800;">›</span>
        </div>
      `).join('');

    showSheet(`
      <div class="sheet-header">
        <div>
          <span class="cat-badge badge-DUONG">${isAdmin ? '🔔 HÀNG ĐỢI PHÊ DUYỆT DỮ LIỆU' : '📋 LỊCH SỬ BÁO CÁO ĐÃ GỬI'}</span>
          <div class="sheet-title">${isAdmin ? `Phiếu báo cáo & đề xuất (${list.length})` : `Phiếu của tôi (${list.length})`}</div>
        </div>
        <button class="close-sheet-btn" onclick="window.__closeSheet()">✕</button>
      </div>
      <div class="filter-tabs">
        <button class="ftab ${state.approvalFilter === 'PENDING' ? 'active' : ''}" onclick="window.__filterApprovals('PENDING')">⏳ Chờ duyệt</button>
        <button class="ftab ${state.approvalFilter === 'APPROVED' ? 'active' : ''}" onclick="window.__filterApprovals('APPROVED')">✅ Đã duyệt</button>
        <button class="ftab ${state.approvalFilter === 'REJECTED' ? 'active' : ''}" onclick="window.__filterApprovals('REJECTED')">❌ Từ chối</button>
        <button class="ftab ${state.approvalFilter === 'ALL' ? 'active' : ''}" onclick="window.__filterApprovals('ALL')">Tất cả</button>
      </div>
      <div>${itemsHtml}</div>
    `);
  }

  window.__filterApprovals = f => openApprovalsSheet(f);
  window.__openReqDetail = id => openRequestDetailSheet(id);

  function openRequestDetailSheet(reqId) {
    const r = state.requests.find(x => x.id === reqId);
    if (!r) return;
    const isAdmin = state.authUser?.role === 'ADMIN';
    if (r.lat && r.lng) map.flyTo([r.lat, r.lng], 18, { duration: 0.6 });

    const stLabel = { PENDING: '⏳ Đang chờ Tài khoản chủ duyệt', APPROVED: '✅ Đã phê duyệt lên dữ liệu chung', REJECTED: '❌ Đã từ chối' };
    const beforeStr = r.beforeData ? Object.entries(r.beforeData).map(([k, v]) => `<div><b>${escapeHtml(k)}:</b> ${escapeHtml(String(v))}</div>`).join('') : '<i>Thêm mới đối tượng</i>';
    const afterStr = Object.entries(r.proposedData || {}).slice(0, 7).map(([k, v]) => `<div><b>${escapeHtml(k)}:</b> ${escapeHtml(String(v))}</div>`).join('');

    showSheet(`
      <div class="sheet-header">
        <div>
          <span class="status-pill st-${r.status}">${stLabel[r.status] || r.status}</span>
          <div class="sheet-title">${escapeHtml(r.targetName)}</div>
          <div class="sheet-meta">Mã ${escapeHtml(r.id)} • Gửi bởi: <b>${escapeHtml(r.submittedByName)}</b></div>
        </div>
        <button class="close-sheet-btn" onclick="window.__openApprovalsBack()">‹</button>
      </div>

      <div class="infra-card" style="margin-bottom:10px;">
        <div class="kv-row"><span class="kv-label">Thời gian gửi</span><span class="kv-val">${new Date(r.submittedAt).toLocaleString('vi-VN')}</span></div>
        <div class="kv-row"><span class="kv-label">Ghi chú hiện trường</span><span class="kv-val"><b>${escapeHtml(r.reporterNote || '-')}</b></span></div>
        ${r.reviewComment ? `<div class="kv-row"><span class="kv-label">Ý kiến duyệt</span><span class="kv-val">${escapeHtml(r.reviewComment)}</span></div>` : ''}
      </div>

      ${r.photoUrl ? `<img class="photo-preview" src="${escapeAttr(r.photoUrl)}" alt="Ảnh hiện trường" />` : ''}

      <div class="diff-box">
        <div class="diff-col">
          <div style="font-weight:700;color:#94a3b8;margin-bottom:4px;">TRƯỚC KHI SỬA</div>
          ${beforeStr}
        </div>
        <div class="diff-col after">
          <div style="font-weight:700;color:#fbbf24;margin-bottom:4px;">ĐỀ XUẤT MỚI</div>
          ${afterStr}
        </div>
      </div>

      ${isAdmin && r.status === 'PENDING' ? `
      <div class="form-group">
        <label>Ghi chú phê duyệt / Lý do từ chối</label>
        <input class="form-control" id="reviewCommentInput" placeholder="VD: Đã kiểm tra, đồng ý cập nhật / Ảnh chưa rõ..." />
      </div>
      <div class="action-row">
        <button class="btn" style="border-color:#ef444466;color:#fca5a5;" onclick="window.__reviewReq('${escapeAttr(r.id)}','REJECTED')">❌ Từ chối</button>
        <button class="btn btn-primary" onclick="window.__reviewReq('${escapeAttr(r.id)}','APPROVED')">✅ Phê duyệt lên dữ liệu chung</button>
      </div>` : `
      <div class="action-row">
        <button class="btn" onclick="window.__openApprovalsBack()">← Quay lại danh sách</button>
      </div>`}
    `);
  }

  window.__openApprovalsBack = () => openApprovalsSheet(state.approvalFilter);

  window.__reviewReq = async function (requestId, decision) {
    const comment = document.getElementById('reviewCommentInput')?.value || '';
    const res = await apiFetch('/api/requests/review', {
      method: 'POST',
      body: JSON.stringify({ requestId, decision, comment })
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || 'Lỗi xử lý phiếu');
      return;
    }
    if (data.overrides) {
      state.overrides = data.overrides;
      saveLocalOverrides();
      renderAssetsLayer();
      renderLightsLayer();
      houseCanvas.redraw();
    }
    await refreshRequestsAndBadges();
    showToast(decision === 'APPROVED' ? '✅ Đã phê duyệt và cập nhật dữ liệu chung!' : '❌ Đã từ chối phiếu báo cáo');
    openApprovalsSheet('PENDING');
  };

  async function openUserManagementSheet() {
    const res = await apiFetch('/api/users');
    const data = await res.json();
    if (!res.ok) return showToast(data.error || 'Không có quyền');

    const usersHtml = (data.users || []).map(u => `
      <div class="route-list-item" style="cursor:default;">
        <div>
          <span class="cat-badge ${u.role === 'ADMIN' ? 'badge-DUONG' : 'badge-NGACH'}">${u.role === 'ADMIN' ? '👑 CHỦ' : '👷 PHỤ'}</span>
          <span class="status-pill ${u.isActive ? 'st-APPROVED' : 'st-REJECTED'}">${u.isActive ? 'Hoạt động' : 'Đã khóa'}</span>
          <div style="font-size:13px;font-weight:700;color:#f8fafc;margin-top:3px;">${escapeHtml(u.fullName)} (${escapeHtml(u.username)})</div>
          <div style="font-size:11px;color:#94a3b8;">${escapeHtml(u.assignedArea || '')}</div>
        </div>
        ${u.role !== 'ADMIN' ? `
        <button class="btn" style="flex:0;min-width:74px;padding:6px 8px;font-size:11px;" onclick="window.__toggleUser('${escapeAttr(u.id)}', ${!u.isActive})">
          ${u.isActive ? '🔒 Khóa' : '🔓 Mở'}
        </button>` : ''}
      </div>
    `).join('');

    showSheet(`
      <div class="sheet-header">
        <div>
          <span class="cat-badge badge-DUONG">👥 QUẢN LÝ TÀI KHOẢN PHỤ</span>
          <div class="sheet-title">Danh sách cán bộ (${data.users.length})</div>
        </div>
        <button class="close-sheet-btn" onclick="window.__closeSheet()">✕</button>
      </div>

      <form id="formCreateSubUser" class="infra-card" style="margin-bottom:12px;">
        <div class="infra-card-title">➕ Cấp tài khoản phụ mới</div>
        <div class="form-row-2">
          <div class="form-group"><label>Tên đăng nhập</label><input class="form-control" name="username" placeholder="VD: canbo3" required /></div>
          <div class="form-group"><label>Mật khẩu</label><input class="form-control" name="password" value="123456" required /></div>
        </div>
        <div class="form-group"><label>Họ tên cán bộ</label><input class="form-control" name="fullName" placeholder="VD: Lê Văn C" required /></div>
        <div class="form-row-2">
          <div class="form-group"><label>Số điện thoại</label><input class="form-control" name="phone" placeholder="09..." /></div>
          <div class="form-group"><label>Tuyến phụ trách</label><input class="form-control" name="assignedArea" placeholder="VD: Đường Ngọc Hòa" /></div>
        </div>
        <button type="submit" class="btn btn-primary" style="width:100%;">Tạo tài khoản phụ</button>
      </form>

      <div>${usersHtml}</div>
    `);

    document.getElementById('formCreateSubUser').addEventListener('submit', async e => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const r2 = await apiFetch('/api/users', {
        method: 'POST',
        body: JSON.stringify({
          username: fd.get('username'),
          password: fd.get('password'),
          fullName: fd.get('fullName'),
          phone: fd.get('phone'),
          assignedArea: fd.get('assignedArea'),
          role: 'REPORTER'
        })
      });
      const d2 = await r2.json();
      if (!r2.ok) return showToast(d2.error || 'Lỗi tạo tài khoản');
      showToast(`Đã tạo tài khoản phụ ${d2.user.username}!`);
      openUserManagementSheet();
    });
  }

  window.__toggleUser = async function (userId, isActive) {
    const res = await apiFetch('/api/users/update', {
      method: 'POST',
      body: JSON.stringify({ userId, isActive })
    });
    if (res.ok) {
      showToast(isActive ? 'Đã mở khóa tài khoản' : 'Đã khóa tài khoản');
      openUserManagementSheet();
    }
  };

  async function openAuditLogsSheet() {
    const res = await apiFetch('/api/audit-logs');
    const data = await res.json();
    if (!res.ok) return showToast(data.error || 'Không có quyền');
    const html = (data.logs || []).map(l => `
      <div class="route-list-item" style="cursor:default;display:block;">
        <div style="font-size:11px;color:#38bdf8;font-weight:700;">${escapeHtml(l.action)} • ${new Date(l.createdAt).toLocaleString('vi-VN')}</div>
        <div style="font-size:12.5px;color:#f8fafc;margin-top:2px;">${escapeHtml(l.summary)}</div>
        <div style="font-size:11px;color:#94a3b8;">Thực hiện: ${escapeHtml(l.actorName)}</div>
      </div>
    `).join('');
    showSheet(`
      <div class="sheet-header">
        <div>
          <span class="cat-badge badge-DUONG">📜 NHẬT KÝ BIẾN ĐỘNG DỮ LIỆU</span>
          <div class="sheet-title">Lịch sử thao tác gần nhất</div>
        </div>
        <button class="close-sheet-btn" onclick="window.__closeSheet()">✕</button>
      </div>
      <div>${html || '<div style="color:#94a3b8;padding:12px;">Chưa có nhật ký.</div>'}</div>
    `);
  }

  // =========================================================================
  // 11. Boot: Load GIS Routes DB, Overrides, Auth Session & Houses DB
  // =========================================================================
  async function boot() {
    try {
      state.db = await fetchJsonWithFallback('/api/routes-db', './data/gis_routes_db.json');
      try {
        const ovRes = await fetch(apiUrl('/api/overrides'));
        if (ovRes.ok && (ovRes.headers.get('content-type') || '').includes('json')) {
          state.overrides = await ovRes.json();
        } else {
          state.overrides = loadLocalOverrides();
        }
      } catch {
        state.overrides = loadLocalOverrides();
      }

      if (state.authToken) {
        try {
          const meRes = await apiFetch('/api/auth/me');
          if (meRes.ok) {
            const me = await meRes.json();
            state.authUser = me.user;
            state.pendingCount = me.pendingCount || 0;
          } else {
            state.authToken = '';
            localStorage.removeItem('chuong_my_gis_token');
          }
        } catch {}
      }

      const c = state.db.meta.counts;
      document.getElementById('cntDuong').textContent = c.duong;
      document.getElementById('cntNgo').textContent = c.ngo;
      document.getElementById('cntNgach').textContent = c.ngach;
      document.getElementById('cntHem').textContent = c.hem;
      document.getElementById('cntHouses').textContent = (c.houses / 1000).toFixed(1) + 'k';
      document.getElementById('headerStats').textContent =
        `${c.totalRoutes.toLocaleString('vi-VN')} tuyến đường/ngõ/ngách • ${c.houses.toLocaleString('vi-VN')} số nhà`;

      renderRoutesAndMarkers();
      await refreshRequestsAndBadges();

      state.housesDb = await fetchJsonWithFallback('/api/houses-db', './data/gis_houses_db.json');
      houseCanvas.redraw();
    } catch (err) {
      console.error(err);
      document.getElementById('headerStats').textContent = 'Lỗi tải dữ liệu GIS';
    }
  }

  boot();
})();
