/**
 * 节点状态页 —— 集群网络拓扑渲染器（独立模块）
 * ------------------------------------------------------------------
 * 数据源：GET /api/nodes/topology（后端由线缆 SN 配对 + LLDP 交叉校验得出）
 *
 * 相比内联旧版的改进：
 *   1. 画布 / 椭圆半径 / 卡片尺寸随节点数自适应，节点少时不空旷、节点多时不重叠；
 *   2. 连线从「卡片边框」引出（旧版从卡内端口芯片引出，对端在上方时会穿过卡片本体）；
 *   3. 悬停节点高亮其全部链路、悬停链路高亮该链路与两端节点，其余元素淡出；
 *   4. 常态只显示速率小胶囊，悬停才展开「端口对 + 线缆 SN」明细，图面更干净；
 *   5. 图例改为 HTML 并随主题变色，与主图内容一致（旧版图例含主图未绘制的管理口/WiFi）；
 *   6. 颜色全部走 CSS 变量，夜间模式不再是一整块刺眼的浅色画布。
 *
 * 对外接口：window.NTTopology.render(topologyData) -> HTML 字符串
 */
(function () {
    'use strict';

    const PAL = {
        head: '#4f46e5', head2: '#2563eb',
        work: '#0ea5e9', work2: '#0284c7',
        online: '#22c55e', offline: '#94a3b8',
        roce: '#f59e0b', roceInk: '#b45309',
        mgmt: '#0d9488', wifi: '#7c3aed',
    };

    // ---------------------------------------------------------------- 工具
    // 本页为中文界面，保留 I18N 调用以便后续切换语言；模块单独加载时也能工作。
    const I18N = window.I18N || {
        t: (s) => s,
        tf: (s, ...args) => String(s).replace(/\{(\d+)\}/g, (m, i) => (
            args[Number(i)] == null ? m : args[Number(i)]
        )),
        extend: () => {},
    };
    function escapeHtml(value) {
        return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
        }[ch]));
    }
    function esc(s) { return escapeHtml(s == null ? '' : s); }
    function tr(s) { return I18N.t(s); }
    function trf() { return I18N.tf.apply(I18N, arguments); }
    function icon(name) {
        if (name === 'world') {
            return '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">'
                + '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18'
                + 'M12 3a15 15 0 0 0 0 18"/></svg>';
        }
        return '';
    }

    /** 该 RoCE 口上已配置的 IPv4 列表（同一物理口可能有多个功能接口地址） */
    function portIps(g) {
        if (!g) return [];
        if (Array.isArray(g.ipv4)) return g.ipv4.filter(Boolean);
        return g.ipv4_text ? String(g.ipv4_text).split(/,\s*/).filter(Boolean) : [];
    }

    /** 从各节点的 RoCE 口地址归纳出互不相同的 /24 网段 */
    function roceSubnets(seq) {
        const out = {};
        (seq || []).forEach(nd => (nd.roce_ports || []).forEach(g => {
            portIps(g).forEach(ip => {
                const m = /^(\d+\.\d+\.\d+)\.\d+$/.exec(ip);
                if (m) out[m[1] + '.0/24'] = 1;
            });
        }));
        return Object.keys(out).sort();
    }

    /** 速率格式化：200000 -> 200G */
    function speedText(mbps) {
        if (!mbps) return '';
        if (mbps >= 1000) return (Math.round((mbps / 1000) * 10) / 10) + 'G';
        return mbps + 'M';
    }

    /** 从交换机 SysDescr 提炼型号：'Cisco Nexus Operating System (NX-OS) Software 7.0(3)I4(7) ...' */
    function switchModel(descr) {
        const s = String(descr || '');
        const m = /Cisco\s+Nexus[\s\S]*?Software\s+([\w.()\-]+)/i.exec(s);
        if (m) return 'Cisco Nexus · NX-OS ' + m[1];
        const m2 = /Cisco\s+([A-Za-z0-9\-]+)/i.exec(s);
        if (m2) return 'Cisco ' + m2[1];
        return '';
    }

    /** 交换机端口名：'ifname Ethernet1/27' -> 'Eth1/27' */
    function swPortLabel(raw) {
        return String(raw || '').replace(/^ifname\s+/i, '').replace(/^Ethernet/i, 'Eth');
    }

    /** 估算文本像素宽度（CJK 与箭头等符号按全宽计），用于自适应胶囊宽度 */    function textWidth(s, size) {
        let w = 0;
        for (const ch of String(s == null ? '' : s)) {
            w += /[\u2e80-\u9fff\u3000-\u303f\uff00-\uffef\u2190-\u21ff\u2600-\u27bf]/.test(ch)
                ? size : size * 0.56;
        }
        return w;
    }

    /** 按可用宽度截断文本（超出部分用省略号），避免相邻文字相互压字 */
    function fitText(s, size, maxW) {
        const str = String(s == null ? '' : s);
        if (maxW <= 0) return '';
        if (textWidth(str, size) <= maxW) return str;
        let out = '';
        for (const ch of str) {
            if (textWidth(out + ch + '…', size) > maxW) break;
            out += ch;
        }
        return (out ? out : str.charAt(0)) + '…';
    }

    function roundRect(x, y, w, h, r) {
        return `M${x + r},${y}h${w - 2 * r}a${r},${r} 0 0 1 ${r},${r}v${h - 2 * r}`
            + `a${r},${r} 0 0 1 ${-r},${r}h${-(w - 2 * r)}a${r},${r} 0 0 1 ${-r},${-r}`
            + `v${-(h - 2 * r)}a${r},${r} 0 0 1 ${r},${-r}z`;
    }

    /** 从矩形中心朝目标点方向求与矩形边框的交点 */
    function edgePoint(c, w, h, target) {
        const dx = target.x - c.x, dy = target.y - c.y;
        if (!dx && !dy) return { x: c.x, y: c.y };
        const sx = dx ? (w / 2) / Math.abs(dx) : Infinity;
        const sy = dy ? (h / 2) / Math.abs(dy) : Infinity;
        const s = Math.min(sx, sy);
        return { x: c.x + dx * s, y: c.y + dy * s };
    }

    /** 二次贝塞尔取点 */
    function bezPoint(a, q, b, s) {
        // q 为空 = 直线（星型拓扑下的「节点 → 交换机」连线）
        if (!q) return { x: a.x + (b.x - a.x) * s, y: a.y + (b.y - a.y) * s };
        const u = 1 - s;
        return {
            x: u * u * a.x + 2 * u * s * q.x + s * s * b.x,
            y: u * u * a.y + 2 * u * s * q.y + s * s * b.y,
        };
    }

    /**
     * 给连线标签选址：沿曲线采样，取「离所有卡片最远 + 尽量靠环外」的点。
     * 密集布局下标签若仍会压住卡片，再沿远离画布中心的方向外推补足。
     */
    function clampPoint(p, pillW, W, H) {
        return {
            x: Math.max(pillW / 2 + 8, Math.min(W - pillW / 2 - 8, p.x)),
            y: Math.max(24, Math.min(H - 24, p.y)),
        };
    }

    /** 该位置上有多少个障碍（卡片/端口标签）与胶囊相交 */
    function hitCount(p, cards, pillW, pillH) {
        const r = { x: p.x - pillW / 2, y: p.y - pillH / 2, w: pillW, h: pillH };
        let n = 0;
        cards.forEach(c => {
            if (r.x < c.x + c.w && c.x < r.x + r.w && r.y < c.y + c.h && c.y < r.y + r.h) n++;
        });
        return n;
    }

    /**
     * 给连线标签选址：在「沿曲线采样的点」+「环外多方向/多半径的候选点」中，
     * 选不压任何障碍、且离连线中点最近的一个。密集布局下曲线整体贴着卡片，
     * 采样点会全部压卡，此时自动落到环外留白带。
     */
    function placeLabel(d, cards, cx, cy, pillW, W, H) {
        const hw = pillW / 2, hh = 21;
        const ideal = d.mid;
        const ang = Math.atan2(ideal.y - cy, ideal.x - cx);

        const cands = [];
        for (let s = 0.12; s <= 0.8801; s += 0.04) cands.push(bezPoint(d.a, d.q, d.b, s));

        // 环外候选：以「该方向上最外侧障碍角点」为基准再往外让出胶囊半径
        for (let k = -3; k <= 3; k++) {
            const a2 = ang + k * 0.17;
            const ux = Math.cos(a2), uy = Math.sin(a2);
            let maxR = 0;
            cards.forEach(c => {
                [[c.x, c.y], [c.x + c.w, c.y], [c.x, c.y + c.h], [c.x + c.w, c.y + c.h]]
                    .forEach(cor => {
                        maxR = Math.max(maxR, (cor[0] - cx) * ux + (cor[1] - cy) * uy);
                    });
            });
            const half = Math.abs(ux) * hw + Math.abs(uy) * hh;
            for (let m = 0; m < 3; m++) {
                const r = maxR + half + 12 + m * 18;
                cands.push({ x: cx + ux * r, y: cy + uy * r });
            }
        }

        let best = null;
        cands.forEach(pt => {
            const p = clampPoint(pt, pillW, W, H);
            const hits = hitCount(p, cards, pillW, 42);
            const dist = Math.hypot(p.x - ideal.x, p.y - ideal.y);
            const score = hits * 100000 + dist;
            if (!best || score < best.score) best = { p: p, score: score };
        });
        return best.p;
    }

    // ---------------------------------------------------------------- 布局
    /**
     * 按环序把节点摆到椭圆上，并自适应画布尺寸。
     * 半径自基准值起，若相邻卡片仍会重叠则逐步外扩，直到留出 gap 间距。
     */
    function hasOverlap(pts, w, h, gap) {
        for (let i = 0; i < pts.length; i++) {
            for (let j = i + 1; j < pts.length; j++) {
                if (Math.abs(pts[i].x - pts[j].x) < w + gap
                    && Math.abs(pts[i].y - pts[j].y) < h + gap) return true;
            }
        }
        return false;
    }

    function layout(count, cardW, cardH) {
        let angles;
        if (count === 1) angles = [0];
        else if (count === 2) angles = [Math.PI, 0];
        else if (count === 3) angles = [-Math.PI / 2, Math.PI / 6, Math.PI * 5 / 6];
        else if (count === 4) angles = [-Math.PI * 3 / 4, -Math.PI / 4, Math.PI / 4, Math.PI * 3 / 4];
        else angles = Array.from({ length: count }, (_, i) => -Math.PI / 2 + i * 2 * Math.PI / count);

        let rx, ry;
        if (count === 1) { rx = ry = 0; }
        else if (count === 2) { rx = cardW * 0.85 + 84; ry = 0; }
        else { rx = cardW * 1.34 + 86; ry = cardH * 1.55 + 70; }

        const gap = 30;
        // 端口标签挂在卡片外侧（伸出约 67×21），重叠判定要把这部分算进去，
        // 否则相邻卡片的端口标签会互相压住；两端标签已错开，只需覆盖单侧伸出量
        const blockW = cardW + 96, blockH = cardH + 52;
        let pts = [];
        for (let it = 0; it < 60; it++) {
            pts = angles.map(a => ({ x: rx * Math.cos(a), y: ry * Math.sin(a) }));
            if (!hasOverlap(pts, blockW, blockH, gap)) break;
            rx *= 1.05;
            ry *= 1.05;
        }

        // 外侧留白除了容纳卡片与端口标签，还要给连线标签留出安置空间
        const padX = 104, padY = 84;
        const halfW = Math.max.apply(null, pts.map(p => Math.abs(p.x))) + cardW / 2 + padX;
        const halfH = Math.max.apply(null, pts.map(p => Math.abs(p.y))) + cardH / 2 + padY;
        const minW = count === 1 ? 700 : (count === 2 ? 940 : 1190);
        const minH = count === 1 ? 400 : (count === 2 ? 535 : 640);
        const W = Math.round(Math.max(minW, halfW * 2));
        const H = Math.round(Math.max(minH, halfH * 2));

        const pos = {};
        pts.forEach((p, i) => { pos[i] = { x: W / 2 + p.x, y: H / 2 + p.y }; });
        return { W: W, H: H, cx: W / 2, cy: H / 2, pos: pos };
    }

    // ---------------------------------------------------------------- 分层布局
    /**
     * 分层（交换机在上、节点一排在下）布局。
     *
     * 真实机房里 RoCE 交换机是机架顶部的汇聚设备，节点全部挂在它下面；
     * 旧版把交换机画在正中间、节点绕成一圈，既不符合物理形态，也让 6 条
     * 上行线全部挤向中心、标签互相压住。这里改成：
     *   · 交换机卡片横跨画布顶部（宽度随节点排布自适应）；
     *   · 节点卡片等距排成一行，中心 x 与交换机底部端口块一一对齐；
     *   · 每条上行是一条竖直直线，标签落在线上，天然不交叉。
     */
    function layoutStacked(count, cardW, cardH) {
        const PAD = 56;          // 画布左右留白
        const GAP = 46;          // 节点卡片间距（要容得下连线上的速率胶囊）
        const SW_TOP = 34;       // 交换机卡片顶部
        const SW_H = 118;        // 交换机卡片高度（含底部端口块）
        const LINK_H = 132;      // 交换机底部 → 节点卡片顶部的连线长度
        const n = Math.max(count, 1);

        const rowW = n * cardW + (n - 1) * GAP;
        const W = Math.round(Math.max(1180, rowW + PAD * 2));
        const nodeTop = SW_TOP + SW_H + LINK_H;
        const H = Math.round(nodeTop + cardH + 52);
        const startX = (W - rowW) / 2 + cardW / 2;

        const pos = {};
        for (let i = 0; i < n; i++) {
            pos[i] = { x: startX + i * (cardW + GAP), y: nodeTop + cardH / 2 };
        }
        return {
            W: W, H: H, pos: pos, nodeTop: nodeTop,
            sw: { x: PAD, y: SW_TOP, w: W - PAD * 2, h: SW_H },
        };
    }

    // ---------------------------------------------------------------- 悬停
    function focusNode(name) {
        const svg = document.getElementById('nt-svg-topo');
        if (!svg) return;
        svg.querySelectorAll('.nt-active').forEach(e => e.classList.remove('nt-active'));
        if (!name) { svg.classList.remove('nt-dim'); return; }
        svg.classList.add('nt-dim');
        svg.querySelectorAll('[data-node]').forEach(e => {
            if (e.getAttribute('data-node') === name) e.classList.add('nt-active');
        });
        svg.querySelectorAll('[data-a][data-b]').forEach(e => {
            if (e.getAttribute('data-a') === name || e.getAttribute('data-b') === name) {
                e.classList.add('nt-active');
            }
        });
    }

    function focusLink(el) {
        const svg = document.getElementById('nt-svg-topo');
        if (!svg) return;
        const a = el.getAttribute('data-a'), b = el.getAttribute('data-b');
        // 交换机上行链路的 b（对端节点）为空，只靠 a/b 匹配会把所有上行一起点亮，
        // 因此额外用 data-k（节点|端口）做单条链路的精确标识
        const k = el.getAttribute('data-k');
        svg.querySelectorAll('.nt-active').forEach(e => e.classList.remove('nt-active'));
        svg.classList.add('nt-dim');
        svg.querySelectorAll('[data-a][data-b]').forEach(e => {
            const hit = k ? e.getAttribute('data-k') === k
                : (e.getAttribute('data-a') === a && e.getAttribute('data-b') === b);
            if (hit) e.classList.add('nt-active');
        });
        svg.querySelectorAll('[data-node]').forEach(e => {
            const n = e.getAttribute('data-node');
            if (n === a || n === b) e.classList.add('nt-active');
        });
    }

    // ---------------------------------------------------------------- 交换机分层主图
    /**
     * 交换机分层主图：交换机横条在上、节点等距排成一行在下。
     * 每条上行是一条竖直直线，交换机底部端口块与节点顶部端口徽标严格同列，
     * 因此端口对应关系一眼可读；速率胶囊交错落位，相邻连线不会互相压住。
     */
    function renderSwitchTopology(t, seq, byName, swLinks, links) {
        const count = seq.length || 1;
        // 节点卡片宽度按台数收缩，尽量让 6~8 台在一屏内排开（再宽交给横向滚动）
        const cardW = count <= 6 ? 188 : (count <= 8 ? 180 : 172);
        // 卡片内是「地址一行 + RoCE 口两行」，128 高时最后一行会贴着底边
        const cardH = 134;
        const HDR = 40;
        const TAB_H = 24;
        const TAB_GAP = 4;       // 端口徽标与卡片顶边的间隙（贴边更像真实端口）
        const geo = layoutStacked(count, cardW, cardH);
        const W = geo.W, H = geo.H, nodeTop = geo.nodeTop;
        const swBox = geo.sw;
        const pos = {};
        seq.forEach((nd, i) => { pos[nd.name] = geo.pos[i]; });

        const sw = t.roce_switch || {};
        const swName = sw.name || tr('RoCE 交换机');
        const swIp = sw.mgmt_ip || '';
        const swVendor = switchModel(sw.descr || '');
        const SW_TAB_W = 68, SW_TAB_H = 22;
        const swTabY = swBox.y + swBox.h - 34;
        const swTabBottom = swTabY + SW_TAB_H;

        // 每台节点的上联口（可能多口）：同一节点多口时按端口名左右均分
        const upByNode = {};
        swLinks.forEach(l => {
            const arr = upByNode[l.a_node] || (upByNode[l.a_node] = []);
            arr.push(l);
        });
        Object.keys(upByNode).forEach(k => {
            upByNode[k].sort((a, b) => String(a.a_port).localeCompare(String(b.a_port)));
        });
        const STEP_TAB = 84;
        /** 该上行链路在「交换机端口块 / 节点顶部徽标」共用的 x 座标 */
        const tabX = new Map();
        swLinks.forEach(l => {
            const arr = upByNode[l.a_node] || [l];
            const k = arr.indexOf(l);
            tabX.set(l, pos[l.a_node].x + (k - (arr.length - 1) / 2) * STEP_TAB);
        });

        /** 取某节点某端口的已配地址 */
        function linkIp(nodeName, portLabel) {
            const nd = byName[nodeName];
            if (!nd) return '';
            const g = (nd.roce_ports || []).filter(x => x.label === portLabel)[0];
            return portIps(g).join(' / ');
        }

        const svg = [];
        const push = s => svg.push(s);

        push('<defs>'
            + '<linearGradient id="ntg-head" x1="0" y1="0" x2="1" y2="1">'
            + `<stop offset="0" stop-color="${PAL.head}"/><stop offset="1" stop-color="${PAL.head2}"/>`
            + '</linearGradient>'
            + '<linearGradient id="ntg-work" x1="0" y1="0" x2="1" y2="1">'
            + `<stop offset="0" stop-color="${PAL.work}"/><stop offset="1" stop-color="${PAL.work2}"/>`
            + '</linearGradient>'
            + '<filter id="ntsh" x="-25%" y="-25%" width="150%" height="170%">'
            + '<feDropShadow dx="0" dy="3" stdDeviation="6" style="flood-color:var(--nt-shadow)"/>'
            + '</filter>'
            + '<filter id="ntsh2" x="-40%" y="-40%" width="180%" height="200%">'
            + '<feDropShadow dx="0" dy="1.5" stdDeviation="3" style="flood-color:var(--nt-shadow-2)"/>'
            + '</filter>'
            + '<pattern id="ntdots" width="24" height="24" patternUnits="userSpaceOnUse">'
            + '<circle cx="1.5" cy="1.5" r="1.25" style="fill:var(--nt-dot)"/></pattern>'
            + '<radialGradient id="ntglow" cx="50%" cy="50%" r="50%">'
            + '<stop offset="0" stop-color="#93c5fd" stop-opacity="0.26"/>'
            + '<stop offset="1" stop-color="#93c5fd" stop-opacity="0"/></radialGradient>'
            + '</defs>');

        push(`<rect x="-200" y="0" width="${W + 400}" height="${H}" rx="14" style="fill:var(--nt-canvas)"/>`);
        push(`<ellipse cx="${W / 2}" cy="${nodeTop + 40}" rx="${W * 0.42}" ry="${H * 0.34}" fill="url(#ntglow)"/>`);
        push(`<rect x="-200" y="0" width="${W + 400}" height="${H}" rx="14" fill="url(#ntdots)" opacity="0.7"/>`);

        // ---- 上行连线（先画，卡片盖住端点更干净）----
        swLinks.forEach(l => {
            const tx = tabX.get(l);
            const nd = byName[l.a_node] || {};
            const down = !nd.online;
            const col = down ? 'var(--nt-line-down)' : PAL.roce;
            const y2 = nodeTop - TAB_H - TAB_GAP;
            const d = `M${tx},${swTabBottom} L${tx},${y2}`;
            push(`<g class="nt-link" data-a="${esc(l.a_node)}" data-b="" data-k="${esc(l.a_node + '|' + l.a_port)}"`
                + ` onmouseover="NTTopology.focusLink(this)" onmouseout="NTTopology.clear()">`);
            push(`<path d="${d}" fill="none" stroke="transparent" stroke-width="18" stroke-linecap="round"/>`);
            push(`<path class="nt-halo" d="${d}" fill="none" stroke="${col}" stroke-width="11"`
                + ` stroke-linecap="round" opacity="${down ? 0.08 : 0.16}"/>`);
            push(`<path class="nt-base" d="${d}" fill="none" stroke="${col}" stroke-width="2.6"`
                + ` stroke-linecap="round"${down ? ' stroke-dasharray="8 7"' : ''}/>`);
            push(`<circle cx="${tx}" cy="${y2}" r="4.6" style="fill:var(--nt-card)"`
                + ` stroke="${col}" stroke-width="2.6"/>`);
            push('</g>');
        });

        // ---- 交换机卡片（横跨顶部）----
        push(`<g class="nt-switch" data-node="${esc(swName)}">`);
        push('<g filter="url(#ntsh)">');
        push(`<rect x="${swBox.x}" y="${swBox.y}" width="${swBox.w}" height="${swBox.h}" rx="14" style="fill:var(--nt-card)"/>`);
        push('</g>');
        push(`<rect x="${swBox.x}" y="${swBox.y}" width="${swBox.w}" height="${swBox.h}" rx="14" fill="none"`
            + ` stroke="${PAL.roce}" stroke-width="1.6"/>`);
        push(`<path d="${roundRect(swBox.x, swBox.y, swBox.w, 5, 2.5)}" fill="${PAL.roce}"/>`);
        // 交换机图标（机架设备：面板灯 + 底部横线）
        const ix = swBox.x + 20, iy = swBox.y + 20;
        push(`<rect x="${ix}" y="${iy}" width="34" height="34" rx="9"`
            + ` style="fill:var(--nt-chip-bg)" stroke="${PAL.roce}" stroke-width="1.3"/>`);
        [0, 1, 2, 3].forEach(k => {
            push(`<rect x="${ix + 7 + k * 5.6}" y="${iy + 9}" width="3.4" height="7" rx="1"`
                + ` fill="${PAL.roce}" opacity="0.85"/>`);
        });
        push(`<rect x="${ix + 7}" y="${iy + 21}" width="20" height="2.6" rx="1.3"`
            + ` fill="${PAL.roce}" opacity="0.45"/>`);
        // 名称 / 型号 / 管理地址
        const nameX = ix + 48;
        push(`<text x="${nameX}" y="${swBox.y + 33}" font-size="15.5" font-weight="700"`
            + ` style="fill:var(--nt-ink)">${esc(fitText(swName, 15.5, swBox.w * 0.42))}</text>`);
        push(`<text x="${nameX}" y="${swBox.y + 52}" font-size="11.5"`
            + ` style="fill:var(--nt-sub)">${esc(fitText(swVendor || sw.descr || tr('RoCE 交换机'), 11.5, swBox.w * 0.55))}</text>`);
        if (swIp) {
            push(`<text x="${nameX}" y="${swBox.y + 70}" font-size="10.5"`
                + ` style="fill:var(--nt-faint);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace">`
                + `${esc(swIp)}</text>`);
        }
        // 右侧统计
        const totalBw = swLinks.reduce((s, l) => s + (Number(l.speed_mbps) || 0), 0);
        const portTotal = (sw.members || []).length || swLinks.length;
        push(`<text x="${swBox.x + swBox.w - 20}" y="${swBox.y + 33}" text-anchor="end" font-size="12"`
            + ` style="fill:var(--nt-sub)">${esc(trf('{0} 个端口 · {1} 条上行', portTotal, swLinks.length))}</text>`);
        if (totalBw) {
            push(`<text x="${swBox.x + swBox.w - 20}" y="${swBox.y + 52}" text-anchor="end" font-size="11.5"`
                + ` style="fill:${PAL.roceInk};font-weight:600">${esc(trf('上行总带宽 {0}', speedText(totalBw) + 'b/s'))}</text>`);
        }
        push(`<title>${esc([swName, swIp, String(sw.descr || '')].filter(Boolean).join(' · '))}</title>`);
        // 背板分隔线：把「设备信息」与「下联端口」分成上下两段，视觉上更像一台机架交换机
        push(`<line x1="${swBox.x + 16}" y1="${swTabY - 12}" x2="${swBox.x + swBox.w - 16}" y2="${swTabY - 12}"`
            + ` stroke="${PAL.roce}" stroke-width="1" opacity="0.22"/>`);
        // 底部端口块：每条上行一格，与下方节点端口徽标同列
        swLinks.forEach(l => {
            const tx = tabX.get(l);
            push(`<rect x="${tx - SW_TAB_W / 2}" y="${swTabY}" width="${SW_TAB_W}" height="${SW_TAB_H}" rx="6"`
                + ` stroke-width="1" style="fill:var(--nt-chip-bg);stroke:var(--nt-chip-bd)"/>`);
            push(`<circle cx="${tx - SW_TAB_W / 2 + 9}" cy="${swTabY + SW_TAB_H / 2}" r="3" fill="${PAL.roce}"/>`);
            push(`<text x="${tx - SW_TAB_W / 2 + 16}" y="${swTabY + SW_TAB_H / 2 + 3.4}" font-size="9.5" font-weight="700"`
                + ` style="fill:var(--nt-chip-ink)">${esc(fitText(swPortLabel(l.b_port), 9.5, SW_TAB_W - 22))}</text>`);
        });
        push('</g>');

        // ---- 节点卡片 ----
        seq.forEach(nd => {
            const p = pos[nd.name];
            const x0 = p.x - cardW / 2, y0 = p.y - cardH / 2;
            const grad = nd.is_head ? 'url(#ntg-head)' : 'url(#ntg-work)';
            const mgmt = nd.mgmt || {};
            const ports = nd.roce_ports || [];

            push(`<g class="nt-node" data-node="${esc(nd.name)}"`
                + ` onmouseover="NTTopology.focus(this.getAttribute('data-node'))"`
                + ` onmouseout="NTTopology.clear()">`);
            push(`<rect class="nt-hl" x="${x0 - 3}" y="${y0 - 3}" width="${cardW + 6}" height="${cardH + 6}"`
                + ` rx="17" fill="none" stroke="${PAL.head2}" stroke-width="2.4"/>`);
            push('<g filter="url(#ntsh)">');
            push(`<rect x="${x0}" y="${y0}" width="${cardW}" height="${cardH}" rx="14" style="fill:var(--nt-card)"/>`);
            push('</g>');
            push(`<rect x="${x0}" y="${y0}" width="${cardW}" height="${cardH}" rx="14" fill="none" stroke-width="1"`
                + ` style="stroke:${nd.online ? 'var(--nt-card-bd)' : 'var(--nt-card-bd-off)'}"/>`);
            push(`<path d="${roundRect(x0, y0, cardW, HDR, 14)}" fill="${grad}"/>`);
            push(`<rect x="${x0}" y="${y0 + HDR - 14}" width="${cardW}" height="14" fill="${grad}"/>`);
            // 卡片只有 188px 宽：角色徽标用「主控 / 工作」两个字的短标签，
            // 主机名才不会被截成「dgx-wo…」
            const roleTxt = nd.is_head ? tr('主控') : tr('工作');
            const rw = textWidth(roleTxt, 11.5) + 22;
            const nameTxt = fitText(nd.name, 14.5, cardW - 13 - rw - 8 - 30);
            push(`<title>${esc(nd.name)}</title>`);
            push(`<circle cx="${x0 + 18}" cy="${y0 + 24}" r="5.6"`
                + ` fill="${nd.online ? PAL.online : PAL.offline}" stroke="#ffffff" stroke-width="1.6"/>`);
            push(`<text x="${x0 + 30}" y="${y0 + 29}" font-size="14.5" font-weight="700" fill="#ffffff">`
                + `${esc(nameTxt)}</text>`);
            push(`<rect x="${x0 + cardW - 13 - rw}" y="${y0 + 12}" width="${rw}" height="24"`
                + ` rx="12" fill="#ffffff" opacity="0.22"/>`);
            push(`<text x="${x0 + cardW - 13 - rw / 2}" y="${y0 + 28}" text-anchor="middle"`
                + ` font-size="11.5" fill="#ffffff">${esc(roleTxt)}</text>`);

            // 只留管理 IP：「IP · 1G」会把同一行挤满，右侧的 RoCE 口数就显示不出来了
            const addr = mgmt.ipv4 || nd.ip || '';
            const upN = ports.filter(g => g.up).length;
            const sumTxt = 'RoCE ' + upN + '/' + ports.length;
            const showSum = 14 + textWidth(addr, 11.5) + 12 + textWidth(sumTxt, 11) <= cardW - 14;
            push(`<text x="${x0 + 14}" y="${y0 + HDR + 20}" font-size="11.5" style="fill:var(--nt-sub)">`
                + `${esc(showSum ? addr : fitText(addr, 11.5, cardW - 28))}</text>`);
            if (showSum) {
                push(`<text x="${x0 + cardW - 14}" y="${y0 + HDR + 20}" text-anchor="end" font-size="11"`
                    + ` style="fill:var(--nt-faint)">${esc(sumTxt)}</text>`);
            }

            // 卡片内 RoCE 口一览（口名 + 速率 + 地址）
            const sortedPorts = ports.slice().sort((a, b) => String(a.label).localeCompare(String(b.label)));
            sortedPorts.forEach((g, k) => {
                const rowY = y0 + HDR + 34 + k * 24;
                const on = !!g.up;
                const gSpd = on && g.speed_mbps ? speedText(g.speed_mbps) : '';
                const gIps = portIps(g).join(' · ');
                push('<g class="nt-pchip">');
                push(`<rect x="${x0 + 10}" y="${rowY}" width="${cardW - 20}" height="20" rx="6" stroke-width="1"`
                    + ` style="fill:${on ? 'var(--nt-chip-bg)' : 'var(--nt-chip-bg-off)'};`
                    + `stroke:${on ? 'var(--nt-chip-bd)' : 'var(--nt-chip-bd-off)'}"/>`);
                push(`<circle cx="${x0 + 21}" cy="${rowY + 10}" r="3.2" fill="${on ? PAL.roce : 'var(--nt-faint)'}"/>`);
                push(`<text x="${x0 + 29}" y="${rowY + 13.5}" font-size="10.5" font-weight="700"`
                    + ` style="fill:${on ? 'var(--nt-chip-ink)' : 'var(--nt-faint)'}">${esc(g.label)}</text>`);
                if (gSpd) {
                    push(`<text x="${x0 + 50}" y="${rowY + 13.5}" font-size="9.5" letter-spacing="0.2"`
                        + ` style="fill:${on ? 'var(--nt-chip-ink)' : 'var(--nt-faint)'}" opacity="0.8">${esc(gSpd)}</text>`);
                }
                const ipX = x0 + 86;
                push(`<text x="${ipX}" y="${rowY + 13.5}" font-size="10.5"`
                    + ` style="fill:${on ? 'var(--nt-chip-ip)' : 'var(--nt-faint)'};`
                    + `font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace">`
                    + `${esc(fitText(gIps || tr('未配置 IP'), 10.5, cardW - 14 - (ipX - x0)))}</text>`);
                push('</g>');
            });

            // 顶部端口徽标：每条上联一枚，与交换机底部端口块同列
            (upByNode[nd.name] || []).forEach(l => {
                const tx = tabX.get(l);
                const g = ports.filter(x => x.label === l.a_port)[0] || {};
                const spd = g.up && g.speed_mbps ? speedText(g.speed_mbps) : '';
                const tw = Math.max(58, Math.min(96,
                    26 + textWidth(l.a_port, 10.5) + (spd ? 14 + textWidth(spd, 9.5) : 6)));
                const ty = nodeTop - TAB_H - TAB_GAP;
                push(`<rect x="${tx - tw / 2}" y="${ty}" width="${tw}" height="${TAB_H}" rx="8" stroke-width="1.1"`
                    + ` style="fill:var(--nt-chip-bg);stroke:var(--nt-chip-bd)"/>`);
                push(`<circle cx="${tx - tw / 2 + 10}" cy="${ty + TAB_H / 2}" r="3.2" fill="${PAL.roce}"/>`);
                push(`<text x="${tx - tw / 2 + 18}" y="${ty + TAB_H / 2 + 3.8}" font-size="10.5" font-weight="700"`
                    + ` style="fill:var(--nt-chip-ink)">${esc(l.a_port)}</text>`);
                if (spd) {
                    push(`<text x="${tx + tw / 2 - 8}" y="${ty + TAB_H / 2 + 3.6}" text-anchor="end" font-size="9.5"`
                        + ` style="fill:var(--nt-chip-ink)" opacity="0.85">${esc(spd)}</text>`);
                }
            });

            push('</g>');
        });

        // ---- 连线标签（最上层）：常态只露速率，悬停展开「端口对 + 地址」----
        swLinks.forEach((l, i) => {
            const tx = tabX.get(l);
            const nd = byName[l.a_node] || {};
            const down = !nd.online;
            const spd = speedText(l.speed_mbps);
            const swPort = swPortLabel(l.b_port) || tr('交换机');
            const ip = linkIp(l.a_node, l.a_port);
            const main = (spd ? spd + 'b/s  ' : '') + l.a_port + ' ↔ ' + swPort;
            const ipTxt = ip ? ip + ' ↔ ' + swIp : '';
            // 胶囊只放速率（'100G'）：节点间距 52px，'100Gb/s' 会与相邻胶囊横向撞上
            const mini = spd || tr('已连接');
            const mw = textWidth(mini, 10.5) + 20;
            const fw = Math.max(textWidth(main, 11), textWidth(ipTxt, 10)) + 28;
            const fh = ipTxt ? 58 : 42;
            // 常态胶囊统一落在连线的同一高度：交错摆放虽然能避开碰撞，
            // 但一排胶囊上下跳动反而更乱；速率缩短后 52px 间距已足够
            const y = (swTabBottom + nodeTop - TAB_H - TAB_GAP) / 2;
            const key = esc(l.a_node + '|' + l.a_port);
            push(`<g class="nt-lbwrap" data-a="${esc(l.a_node)}" data-b="" data-k="${key}"`
                + ` onmouseover="NTTopology.focusLink(this)" onmouseout="NTTopology.clear()">`);
            push('<g class="nt-lb-mini">');
            push(`<rect x="${tx - mw / 2}" y="${y - 12}" width="${mw}" height="24" rx="12"`
                + ` style="fill:var(--nt-label-bg);stroke:var(--nt-label-bd)" stroke-width="1"/>`);
            push(`<text x="${tx}" y="${y + 3.8}" text-anchor="middle" font-size="10.5" font-weight="600"`
                + ` style="fill:${down ? 'var(--nt-faint)' : 'var(--nt-chip-ip)'};`
                + `font-variant-numeric:tabular-nums">${esc(mini)}</text>`);
            push('</g>');
            push('<g class="nt-lb-full" filter="url(#ntsh2)">');
            push(`<rect x="${tx - fw / 2}" y="${y - fh / 2}" width="${fw}" height="${fh}" rx="12"`
                + ` style="fill:var(--nt-label-bg);stroke:var(--nt-label-bd)" stroke-width="1.2"/>`);
            push(`<text x="${tx}" y="${y - fh / 2 + 17}" text-anchor="middle" font-size="11" font-weight="700"`
                + ` style="fill:${down ? 'var(--nt-faint)' : PAL.roceInk}">${esc(main)}</text>`);
            if (ipTxt) {
                push(`<text x="${tx}" y="${y - fh / 2 + 32}" text-anchor="middle" font-size="9.5"`
                    + ` style="fill:var(--nt-sub);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace">`
                    + `${esc(ipTxt)}</text>`);
            }
            push(`<text x="${tx}" y="${y + fh / 2 - 8}" text-anchor="middle" font-size="9.5"`
                + ` style="fill:var(--nt-faint)">${esc(tr('RoCE 上行'))}</text>`);
            push('</g>');
            push('</g>');
        });

        const downN = swLinks.filter(l => !(byName[l.a_node] || {}).online).length;
        const minW = Math.max(720, Math.round(W * 0.7));
        const svgHtml = `<svg id="nt-svg-topo" viewBox="0 0 ${W} ${H}" class="nt-svg nt-svg-topo"`
            + ` style="min-width:${minW}px" preserveAspectRatio="xMidYMid meet">${svg.join('')}</svg>`;
        return `<div class="nt-scroll" tabindex="0" aria-label="拓扑图滚动区域">${svgHtml}</div>`
            + legendHtml(seq, links, downN, roceSubnets(seq), true, swLinks, t)
            + renderMgmt(t, W, H, minW);
    }

    // ---------------------------------------------------------------- 主图
    function renderTopology(t) {
        const nodes = (t && t.nodes) || [];
        if (!nodes.length) {
            return `<div class="empty-state">${esc((t && t.error) || tr('暂无节点数据'))}</div>`;
        }
        const links = (t.links || []).filter(l => l.matched && l.a_node && l.b_node);
        // RoCE 交换机拓扑：节点经交换机星型互联（后端 roce_topology='switch'）。
        // 该模式下有一类连线是「节点口 → 交换机口」：b_node 为空、b_switch 有值，
        // 上面的 filter 会把它们滤掉，必须单独取出来。
        const isSwitchTopo = (t && t.roce_topology === 'switch')
            && !!(t && t.roce_switch);
        const swLinks = isSwitchTopo
            ? (t.links || []).filter(l => l.kind === 'to-switch' && l.a_node)
            : [];

        // 环序：后端给出则用，否则按返回顺序
        const byName = {};
        nodes.forEach(n => { byName[n.name] = n; });
        const seq = ((t.ring_order && t.ring_order.length) ? t.ring_order : nodes.map(n => n.name))
            .map(nm => byName[nm]).filter(Boolean);
        nodes.forEach(n => { if (seq.indexOf(n) < 0) seq.push(n); });

        const count = seq.length || 1;
        // RoCE 交换机拓扑走独立分层渲染（交换机在上、节点一排在下），
        // 不再把交换机挤在圆心、节点绕成一圈
        if (isSwitchTopo) {
            return renderSwitchTopology(t, seq, byName, swLinks, links);
        }
        // 卡片与端口标签（端口标签贴在卡片边框上，代表真实的 RoCE 口）
        // 卡片内要放「主机信息 + 两个 RoCE 口 + 地址」，比旧版高一些才能把 IP 直接读出来
        const cardW = count <= 4 ? 262 : (count <= 8 ? 240 : 218);
        const cardH = 128;
        const HDR = 40;
        const TAB_W = 62, TAB_H = 24;
        // 带 RoCE 地址的端口标签用两行（口名+速率 / 地址），高度要相应加大
        const TAB_H_IP = 36;

        const geo = layout(count, cardW, cardH);
        const W = geo.W, H = geo.H, cx = geo.cx, cy = geo.cy;
        const pos = {};
        seq.forEach((nd, i) => { pos[nd.name] = geo.pos[i]; });

        // ---- 端口标签定位：按「对端方位」决定贴在卡片的哪条边，即线缆实际引出的位置 ----
        const tabs = {};      // `节点|端口` -> {cx, cy}
        const tabRects = [];  // 供连线标签避让
        seq.forEach(nd => {
            const p = pos[nd.name];
            const x0 = p.x - cardW / 2, y0 = p.y - cardH / 2;
            const bucket = { left: [], right: [], top: [], bottom: [] };
            (nd.roce_ports || []).forEach(g => {
                const pe = (g.peer && g.peer.node) ? pos[g.peer.node] : null;
                let side;
                if (pe) {
                    const dx = pe.x - p.x, dy = pe.y - p.y;
                    side = (Math.abs(dx) >= Math.abs(dy))
                        ? (dx >= 0 ? 'right' : 'left')
                        : (dy >= 0 ? 'bottom' : 'top');
                } else if (isSwitchTopo && g.switch) {
                    // 星型：口连到交换机，徽标一律朝画布中心引出（即线缆的真实方向）
                    const dx = cx - p.x, dy = cy - p.y;
                    side = (Math.abs(dx) >= Math.abs(dy))
                        ? (dx >= 0 ? 'right' : 'left')
                        : (dy >= 0 ? 'bottom' : 'top');
                } else {
                    side = 'bottom';   // 未接线的口统一排在卡片下沿
                }
                // 未接线的口不参与「同侧多口均分」：它不引出任何连线，只要有个小徽标
                // 交代「这个口存在但没插线」即可。若与已接线口挤在同一侧均分，
                // 步长会把两枚徽标推向卡片两端，未接线那枚会压到卡片本体上。
                const isIdlePort = !g.up && !g.peer && !g.switch;
                // 徽标宽度按「口名 + 速率」实测（地址在卡片内展示，这里不再占宽）
                const spd = (g.up && g.speed_mbps) ? speedText(g.speed_mbps) : '';
                const headW = 26 + textWidth(g.label, 10.5) + (spd ? 14 + textWidth(spd, 9.5) : 6);
                const tw = Math.max(58, Math.min(96, Math.round(headW)));
                // 同一条链路两端的标签朝相反方向错开：两侧标签探进同一段间隙时不会对撞
                const skew = pe ? ((nd.name < g.peer.node) ? 13 : -13) : 0;
                bucket[side].push({ g: g, w: tw, skew: skew, h: TAB_H });
            });
            Object.keys(bucket).forEach(side => {
                const items = bucket[side];
                if (!items.length) return;
                const maxW = Math.max.apply(null, items.map(it => it.w));
                const vertical = (side === 'left' || side === 'right');
                // 徽标已统一为单行高度，同一侧多口时步长固定即可
                const mid = vertical ? y0 + cardH / 2 : x0 + cardW / 2;
                const step = vertical ? TAB_H + 10 : maxW + 10;
                // 先按「均分 + 两端错开」算出各自位置，再排序强制最小间距，最后整体居中：
                // 否则同一节点上多个口的错开量可能互相抵消，把两个标签挤到一起
                const slots = items.map((it, k) => ({
                    it: it,
                    pos: mid + (k - (items.length - 1) / 2) * step + it.skew,
                }));
                slots.sort((a, b) => a.pos - b.pos);
                for (let i = 1; i < slots.length; i++) {
                    slots[i].pos = Math.max(slots[i].pos, slots[i - 1].pos + step);
                }
                const shift = (slots[0].pos + slots[slots.length - 1].pos) / 2 - mid;
                slots.forEach(s => { s.pos -= shift; });

                slots.forEach(s => {
                    const it = s.it, tw = it.w, th = it.h;
                    let tc;
                    // 徽标整块放在卡片外侧（只搭边 2px）：卡片内部的空间全部留给文字，
                    // 徽标不可能压住主机名 / 地址 / RoCE 口一览；
                    // 沿边位置严格收在本条边内，相邻两条边上的徽标也不会在拐角撞到一起
                    const LAP = 2;
                    if (vertical) {
                        tc = {
                            cx: side === 'right' ? x0 + cardW + tw / 2 - LAP : x0 - tw / 2 + LAP,
                            cy: Math.max(y0 + th / 2 + 1,
                                Math.min(y0 + cardH - th / 2 - 1, s.pos)),
                        };
                    } else {
                        tc = {
                            cx: Math.max(x0 + tw / 2 + 1,
                                Math.min(x0 + cardW - tw / 2 - 1, s.pos)),
                            cy: side === 'bottom' ? y0 + cardH + th / 2 - LAP : y0 - th / 2 + LAP,
                            // 上下两侧的徽标必须贴在卡片竖向外沿（上沿 / 下沿）之外，
                            // 不能只是沿边滑动：否则同一侧多个口时步长会把徽标推离本边，
                            // 变成压在卡片本体上（星型下 p0/p1 两个口时会复现）
                            clampY: true,
                        };
                    }
                    tc.w = tw;
                    tc.h = th;
                    tc.card = { x: x0, y: y0, w: cardW, h: cardH };
                    tabs[nd.name + '|' + it.g.label] = tc;
                    tabRects.push({ x: tc.cx - tw / 2, y: tc.cy - th / 2, w: tw, h: th });
                });
            });
        });

        /** 连线的「真实接口」锚点：从该口的端口标签外侧边缘引出 */
        function portAnchor(nodeName, portLabel, toward) {
            const tc = tabs[nodeName + '|' + portLabel];
            if (!tc) return null;
            const c = { x: tc.cx, y: tc.cy };
            const p = edgePoint(c, tc.w, tc.h, toward);
            const card = tc.card;
            // 兜底：对端方位与端口所在边不一致时，交点会落回卡片内部，
            // 此时改为从端口朝卡片外侧引出，保证连线永远不插进卡片本体
            if (p.x > card.x && p.x < card.x + card.w && p.y > card.y && p.y < card.y + card.h) {
                const ox = tc.cx - (card.x + card.w / 2);
                const oy = tc.cy - (card.y + card.h / 2);
                return edgePoint(c, tc.w, tc.h, { x: tc.cx + ox, y: tc.cy + oy });
            }
            return p;
        }

        const svg = [];
        const push = s => svg.push(s);

        push('<defs>'
            + '<linearGradient id="ntg-head" x1="0" y1="0" x2="1" y2="1">'
            + `<stop offset="0" stop-color="${PAL.head}"/><stop offset="1" stop-color="${PAL.head2}"/>`
            + '</linearGradient>'
            + '<linearGradient id="ntg-work" x1="0" y1="0" x2="1" y2="1">'
            + `<stop offset="0" stop-color="${PAL.work}"/><stop offset="1" stop-color="${PAL.work2}"/>`
            + '</linearGradient>'
            // 投影颜色走 CSS 变量：夜间底色很暗，硬编码的深色阴影完全看不见，
            // 卡片会与画布糊成一片（只在暗色下换色，浅色取值与旧版一致）
            + '<filter id="ntsh" x="-25%" y="-25%" width="150%" height="170%">'
            + '<feDropShadow dx="0" dy="3" stdDeviation="6" style="flood-color:var(--nt-shadow)"/>'
            + '</filter>'
            + '<filter id="ntsh2" x="-40%" y="-40%" width="180%" height="200%">'
            + '<feDropShadow dx="0" dy="1.5" stdDeviation="3" style="flood-color:var(--nt-shadow-2)"/>'
            + '</filter>'
            + '<pattern id="ntdots" width="24" height="24" patternUnits="userSpaceOnUse">'
            + '<circle cx="1.5" cy="1.5" r="1.25" style="fill:var(--nt-dot)"/></pattern>'
            + '<radialGradient id="ntglow" cx="50%" cy="50%" r="50%">'
            + '<stop offset="0" stop-color="#93c5fd" stop-opacity="0.28"/>'
            + '<stop offset="1" stop-color="#93c5fd" stop-opacity="0"/></radialGradient>'
            + '</defs>');

        push(`<rect x="-200" y="0" width="${W + 400}" height="${H}" rx="14" style="fill:var(--nt-canvas)"/>`);
        push(`<circle cx="${cx}" cy="${cy}" r="${Math.min(W, H) * 0.42}" fill="url(#ntglow)"/>`);
        push(`<rect x="-200" y="0" width="${W + 400}" height="${H}" rx="14" fill="url(#ntdots)" opacity="0.7"/>`);

        // ---- 连线几何（先算好，卡片之后绘制，保证线在卡片之上）----
        const drawn = [];
        links.forEach(l => {
            const na = byName[l.a_node], nb = byName[l.b_node];
            const pa = pos[l.a_node], pb = pos[l.b_node];
            if (!na || !nb || !pa || !pb) return;
            const a = portAnchor(l.a_node, l.a_port, pb) || edgePoint(pa, cardW, cardH, pb);
            const b = portAnchor(l.b_node, l.b_port, pa) || edgePoint(pb, cardW, cardH, pa);
            const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
            const dx = b.x - a.x, dy = b.y - a.y;
            const len = Math.max(1, Math.hypot(dx, dy));
            // 弧线朝远离画布中心的一侧拱起：四角布局下才不会向中心凹陷
            const bow = Math.min(34, len * 0.12);
            let ox = (-dy / len) * bow, oy = (dx / len) * bow;
            if (ox * (mx - cx) + oy * (my - cy) < 0) { ox = -ox; oy = -oy; }
            drawn.push({
                a: a, b: b,
                q: { x: mx + ox, y: my + oy },
                mid: { x: mx + ox * 0.5, y: my + oy * 0.5 },
                down: !(na.online && nb.online),
                col: (na.online && nb.online) ? PAL.roce : 'var(--nt-line-down)',
                link: l,
            });
        });

        // ---- 交换机 → 节点连线（星型）：从端口徽标内侧引到交换机图标外缘 ----
        const swCenter = { x: cx, y: cy };
        const SW_W = 176, SW_H = 74;             // 交换机图标尺寸
        swLinks.forEach(l => {
            const na = byName[l.a_node];
            const pa = pos[l.a_node];
            if (!na || !pa) return;
            const a = portAnchor(l.a_node, l.a_port, swCenter) || edgePoint(pa, cardW, cardH, swCenter);
            // 终点落在交换机矩形外缘、朝向该节点的一侧
            const b = edgePoint(swCenter, SW_W, SW_H, a);
            const down = !na.online;
            drawn.push({
                a: a, b: b,
                q: null,                      // 星型连线走直线，不拱起
                mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
                down: down,
                col: down ? 'var(--nt-line-down)' : PAL.roce,
                link: l,
                toSwitch: true,
            });
        });

        // ---- 节点卡片 ----
        const cardRects = [];
        seq.forEach(nd => {
            const p = pos[nd.name];
            const x0 = p.x - cardW / 2, y0 = p.y - cardH / 2;
            cardRects.push({ x: x0, y: y0, w: cardW, h: cardH });
            const grad = nd.is_head ? 'url(#ntg-head)' : 'url(#ntg-work)';
            const mgmt = nd.mgmt || {};
            const ports = nd.roce_ports || [];

            push(`<g class="nt-node" data-node="${esc(nd.name)}"`
                + ` onmouseover="NTTopology.focus(this.getAttribute('data-node'))"`
                + ` onmouseout="NTTopology.clear()">`);
            push(`<rect class="nt-hl" x="${x0 - 3}" y="${y0 - 3}" width="${cardW + 6}" height="${cardH + 6}"`
                + ` rx="17" fill="none" stroke="${PAL.head2}" stroke-width="2.4"/>`);
            push('<g filter="url(#ntsh)">');
            push(`<rect x="${x0}" y="${y0}" width="${cardW}" height="${cardH}" rx="14" style="fill:var(--nt-card)"/>`);
            push('</g>');
            push(`<rect x="${x0}" y="${y0}" width="${cardW}" height="${cardH}" rx="14" fill="none" stroke-width="1"`
                + ` style="stroke:${nd.online ? 'var(--nt-card-bd)' : 'var(--nt-card-bd-off)'}"/>`);
            push(`<path d="${roundRect(x0, y0, cardW, HDR, 14)}" fill="${grad}"/>`);
            push(`<rect x="${x0}" y="${y0 + HDR - 14}" width="${cardW}" height="14" fill="${grad}"/>`);
            const roleTxt = nd.is_head ? tr('主控') : tr('工作节点');
            const rw = textWidth(roleTxt, 11.5) + 22;
            // 名称按「到角色徽标为止」的可用宽度截断，避免长主机名压到徽标上（完整名走 title 悬停提示）
            const nameTxt = fitText(nd.name, 15.5, cardW - 13 - rw - 8 - 37);
            push(`<title>${esc(nd.name)}</title>`);
            push(`<circle cx="${x0 + 22}" cy="${y0 + 24}" r="6"`
                + ` fill="${nd.online ? PAL.online : PAL.offline}" stroke="#ffffff" stroke-width="1.6"/>`);
            push(`<text x="${x0 + 37}" y="${y0 + 29}" font-size="15.5" font-weight="700" fill="#ffffff">`
                + `${esc(nameTxt)}</text>`);
            push(`<rect x="${x0 + cardW - 13 - rw}" y="${y0 + 12}" width="${rw}" height="24"`
                + ` rx="12" fill="#ffffff" opacity="0.22"/>`);
            push(`<text x="${x0 + cardW - 13 - rw / 2}" y="${y0 + 28}" text-anchor="middle"`
                + ` font-size="11.5" fill="#ffffff">${esc(roleTxt)}</text>`);

            const addr = (mgmt.ipv4 || nd.ip || '')
                + (mgmt.speed_mbps ? '  ·  ' + speedText(mgmt.speed_mbps) : '');
            const upN = ports.filter(g => g.up).length;
            const sumTxt = trf('RoCE {0}/{1} 口', upN, ports.length);
            // 地址与「RoCE x/y 口」各占一行两端：宽度不够时优先保住地址，其次截断，避免压字
            const showSum = 14 + textWidth(addr, 11.5) + 12 + textWidth(sumTxt, 11) <= cardW - 14;
            push(`<text x="${x0 + 14}" y="${y0 + HDR + 20}" font-size="11.5" style="fill:var(--nt-sub)">`
                + `${esc(showSum ? addr : fitText(addr, 11.5, cardW - 28))}</text>`);
            if (showSum) {
                push(`<text x="${x0 + cardW - 14}" y="${y0 + HDR + 20}" text-anchor="end" font-size="11"`
                    + ` style="fill:var(--nt-faint)">${esc(sumTxt)}</text>`);
            }

            // ---- 卡片内 RoCE 口一览：口名 + 速率 + 该口全部 IP ----
            // 直接把地址放在机器自己的卡片上（而不是甩在卡片外的四散小标签里），
            // 一屏就能读出「哪台机器的哪个口是哪个网段」，卡片外只保留极简的连线锚点
            const sortedPorts = ports.slice().sort((a, b) => String(a.label).localeCompare(String(b.label)));
            sortedPorts.forEach((g, k) => {
                const rowY = y0 + HDR + 34 + k * 24;
                const on = !!g.up;
                const lbl = String(g.label || '');
                const gSpd = on && g.speed_mbps ? speedText(g.speed_mbps) : '';
                const gIps = portIps(g).join(' · ');
                push(`<g class="nt-pchip${on ? '' : ' nt-pchip-off'}">`);
                push(`<rect x="${x0 + 10}" y="${rowY}" width="${cardW - 20}" height="20" rx="6" stroke-width="1"`
                    + ` style="fill:${on ? 'var(--nt-chip-bg)' : 'var(--nt-chip-bg-off)'};`
                    + `stroke:${on ? 'var(--nt-chip-bd)' : 'var(--nt-chip-bd-off)'}"/>`);
                push(`<circle cx="${x0 + 21}" cy="${rowY + 10}" r="3.2"`
                    + ` fill="${on ? PAL.roce : 'var(--nt-faint)'}"/>`);
                push(`<text x="${x0 + 29}" y="${rowY + 13.5}" font-size="10.5" font-weight="700"`
                    + ` style="fill:${on ? 'var(--nt-chip-ink)' : 'var(--nt-faint)'}">${esc(lbl)}</text>`);
                if (gSpd) {
                    push(`<text x="${x0 + 50}" y="${rowY + 13.5}" font-size="9.5" letter-spacing="0.2"`
                        + ` style="fill:${on ? 'var(--nt-chip-ink)' : 'var(--nt-faint)'}" opacity="0.8">`
                        + `${esc(gSpd)}</text>`);
                }
                // 地址左对齐起于固定列：多行地址逐位对齐，逐台比对网段时视线不用来回跳
                const ipX = x0 + 88;
                push(`<text x="${ipX}" y="${rowY + 13.5}" font-size="10.5"`
                    + ` style="fill:${on ? 'var(--nt-chip-ip)' : 'var(--nt-faint)'};`
                    + `font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace">`
                    + `${esc(fitText(gIps || tr('未配置 IP'), 10.5, cardW - 20 - (ipX - x0 - 10) - 8))}</text>`);
                const titleBits = [lbl + (gSpd ? ' · ' + gSpd + 'b/s' : '')]
                    .concat(portIps(g))
                    .concat(g.peer ? ['→ ' + g.peer.node + ' ' + (g.peer.port || '')] : []);
                if (g.ifaces && g.ifaces.length) titleBits.push(g.ifaces.join(' / '));
                push(`<title>${esc(titleBits.join(' · '))}</title>`);
                push('</g>');
            });

            // 端口锚点：卡片边框上的一枚小徽标（口名 + 速率），连线正从这里引出。
            // 地址已经写进卡片内的口一览，这里只保留最小信息，图面才不碎
            ports.forEach(g => {
                const tc = tabs[nd.name + '|' + g.label];
                if (!tc) return;
                const active = !!g.up;
                const bx = tc.cx - tc.w / 2, by = tc.cy - TAB_H / 2;
                const spd = active && g.speed_mbps ? speedText(g.speed_mbps) : '';
                push(`<rect x="${bx}" y="${by}" width="${tc.w}" height="${TAB_H}" rx="8" stroke-width="1.1"`
                    + ` style="fill:${active ? 'var(--nt-chip-bg)' : 'var(--nt-chip-bg-off)'};`
                    + `stroke:${active ? 'var(--nt-chip-bd)' : 'var(--nt-chip-bd-off)'}"/>`);
                push(`<circle cx="${bx + 10}" cy="${tc.cy}" r="3.2"`
                    + ` fill="${active ? PAL.roce : 'var(--nt-faint)'}"/>`);
                push(`<text x="${bx + 18}" y="${tc.cy + 3.8}" font-size="10.5" font-weight="700"`
                    + ` style="fill:${active ? 'var(--nt-chip-ink)' : 'var(--nt-faint)'}">`
                    + `${esc(g.label)}</text>`);
                if (spd) {
                    push(`<text x="${bx + tc.w - 8}" y="${tc.cy + 3.6}" text-anchor="end" font-size="9.5"`
                        + ` style="fill:${active ? 'var(--nt-chip-ink)' : 'var(--nt-faint)'}" opacity="0.85">`
                        + `${esc(spd)}</text>`);
                }
                const tip = [g.label + (spd ? ' · ' + spd + 'b/s' : '')]
                    .concat(portIps(g))
                    .concat(g.peer ? ['→ ' + g.peer.node + ' ' + (g.peer.port || '')] : []);
                push(`<title>${esc(tip.join(' · '))}</title>`);
            });
            push('</g>');
        });

        // ---- 连线（画在卡片之上；端点已落在卡片边框，不会穿卡）----
        drawn.forEach(d => {
            const l = d.link;
            const dPath = d.q
                ? `M${d.a.x},${d.a.y} Q${d.q.x},${d.q.y} ${d.b.x},${d.b.y}`
                : `M${d.a.x},${d.a.y} L${d.b.x},${d.b.y}`;
            // 星型连线终点是交换机图标而非节点：第二端点不画（否则会盖在交换机上）
            const dataB = l.b_node || '';
            push(`<g class="nt-link" data-a="${esc(l.a_node)}" data-b="${esc(dataB)}"`
                + ` onmouseover="NTTopology.focusLink(this)" onmouseout="NTTopology.clear()">`);
            push(`<path d="${dPath}" fill="none" stroke="transparent" stroke-width="20" stroke-linecap="round"/>`);
            push(`<path class="nt-halo" d="${dPath}" fill="none" stroke="${d.col}" stroke-width="11"`
                + ` stroke-linecap="round" opacity="${d.down ? 0.08 : 0.16}"/>`);
            push(`<path class="nt-base" d="${dPath}" fill="none" stroke="${d.col}" stroke-width="2.6"`
                + ` stroke-linecap="round"${d.down ? ' stroke-dasharray="8 7"' : ''}/>`);
            if (!d.toSwitch) {
                [d.a, d.b].forEach(pt => {
                    push(`<circle cx="${pt.x}" cy="${pt.y}" r="4.6" style="fill:var(--nt-card)"`
                        + ` stroke="${d.col}" stroke-width="2.6"/>`);
                });
            } else {
                push(`<circle cx="${d.a.x}" cy="${d.a.y}" r="4.6" style="fill:var(--nt-card)"`
                    + ` stroke="${d.col}" stroke-width="2.6"/>`);
            }
            push('</g>');
        });

        // ---- 中心汇总（单节点无拓扑，不画）----
        const onlineN = nodes.filter(n => n.online).length;
        const downN = drawn.filter(d => d.down).length;
        const subnetKeys = roceSubnets(seq);
        let hubRect = null;
        if (isSwitchTopo) {
            // ---- RoCE 交换机（星型中心）----
            const sw = t.roce_switch || {};
            const swW = 176, swH = 74;
            const swX = cx - swW / 2, swY = cy - swH / 2;
            hubRect = { x: swX - 10, y: swY - 26, w: swW + 20, h: swH + 92 };
            const portsUp = (sw.members || []).length;
            const descr = String(sw.descr || '');
            // 从 SysDescr 里提炼出厂商型号，过长不画（完整文本走悬停 title）
            const m = /Cisco\s+(\S+)[^)]*\)?\s*([\w.\-()]+)?/.exec(descr) || [];
            const swTitle = sw.name || tr('RoCE 交换机');
            const swSub = sw.mgmt_ip || '';
            push(`<g class="nt-switch" data-node="${esc(swTitle)}">`);
            push(`<rect x="${swX}" y="${swY}" width="${swW}" height="${swH}" rx="12"`
                + ` style="fill:var(--nt-card)" stroke="${PAL.roce}" stroke-width="2.4"/>`);
            // 交换机图标：四个向外的箭头，示意「多口互联」
            const ax = swX + 22, ay = swY + 22;
            [0, 1, 2, 3].forEach(i => {
                const dx = (i % 2 ? 1 : -1) * 7, dy = (i < 2 ? -1 : 1) * 5;
                push(`<path d="M${ax + dx * 0.15},${ay + dy * 0.15} L${ax + dx},${ay + dy}"`
                    + ` stroke="${PAL.roce}" stroke-width="2.2" stroke-linecap="round" fill="none"/>`);
            });
            push(`<text x="${cx + 12}" y="${cy - 6}" text-anchor="middle" font-size="13.5" font-weight="700"`
                + ` style="fill:var(--nt-card-ink)">${esc(fitText(swTitle, 13.5, swW - 58))}</text>`);
            push(`<text x="${cx + 12}" y="${cy + 10}" text-anchor="middle" font-size="9.5"`
                + ` style="fill:var(--nt-sub);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace">`
                + `${esc(swSub || tr('RoCE 交换机'))}</text>`);
            push(`<text x="${cx}" y="${cy + 28}" text-anchor="middle" font-size="9.5" style="fill:var(--nt-faint)">`
                + `${esc(trf('{0} 个端口 · {1} 条上行', portsUp, swLinks.length))}</text>`);
            push(`<title>${esc([swTitle, swSub, descr].filter(Boolean).join(' · '))}</title>`);
            push('</g>');
            // 交换机上方标注：让读者一眼知道中间这是什么
            push(`<text x="${cx}" y="${swY - 10}" text-anchor="middle" font-size="10.5" font-weight="600"`
                + ` style="fill:${PAL.roceInk}">${esc(tr('RoCE 交换机'))}</text>`);
        } else if (count >= 2) {
            const hubR = Math.max(50, Math.min(80, Math.min(cx, cy) * 0.36));
            // 只有两台机器时中线恰好穿过中心，汇总圆下移避让
            const hubY = (count === 2) ? (cy + cardH / 2 + hubR + 30) : cy;
            // 汇总圆也要参与连线标签避让，否则标签会盖在中间的统计文字上
            hubRect = { x: cx - hubR - 8, y: hubY - hubR - 8, w: (hubR + 8) * 2, h: (hubR + 8) * 2 };
            const totalBw = drawn.reduce((s, d) => s + (Number(d.link.speed_mbps) || 0), 0);
            push(`<circle cx="${cx}" cy="${hubY}" r="${hubR}" style="fill:var(--nt-hub)"`
                + ` stroke="var(--nt-hub-bd)" stroke-width="1.5" stroke-dasharray="6 6"/>`);
            push(`<text x="${cx}" y="${hubY - 5}" text-anchor="middle" font-size="${Math.round(hubR * 0.44)}"`
                + ` font-weight="700" style="fill:${onlineN === nodes.length ? PAL.online : PAL.head2}">${onlineN}`
                + `<tspan font-size="${Math.round(hubR * 0.22)}" style="fill:var(--nt-faint)">/${nodes.length}</tspan></text>`);
            push(`<text x="${cx}" y="${hubY + 15}" text-anchor="middle" font-size="11" style="fill:var(--nt-sub)">`
                + `${esc(tr('节点在线'))}</text>`);
            push(`<text x="${cx}" y="${hubY + 32}" text-anchor="middle" font-size="10" style="fill:var(--nt-faint)">`
                + `${esc(trf('RoCE 链路 {0} 条', drawn.length))}</text>`);
            if (totalBw) {
                push(`<text x="${cx}" y="${hubY + 47}" text-anchor="middle" font-size="10" style="fill:var(--nt-faint)">`
                    + `${esc(trf('链路总带宽 {0}', speedText(totalBw) + 'b/s'))}</text>`);
            }
        }

        // ---- 连线标签（最上层；常态速率小标签，悬停展开明细）----
        // 避让对象同时包含卡片与端口标签
        const labelObstacles = cardRects.concat(tabRects);
        if (hubRect) labelObstacles.push(hubRect);
        /** 取某节点某端口已配的地址（用于链路悬停明细） */
        function linkPortIp(nodeName, portLabel) {
            const nd = byName[nodeName];
            if (!nd) return '';
            const g = (nd.roce_ports || []).filter(x => x.label === portLabel)[0];
            return portIps(g).join(' / ');
        }

        /**
         * 把避让后的选址点拉回曲线上的最近点（只纠正垂直偏移，不改变沿线位置）。
         * 速率胶囊变长后，若选址点在远处，胶囊会显得与连线脱节；
         * 这里在可用范围内保证胶囊底边贴着曲线，绝不悬空。
         */
        function pullToCurve(p, curve, pillW, obstacles) {
            const pillH = 24;
            // 采样点分两轮打分：先只要「不压卡片/端口徽标」的点（长胶囊紧挨卡片会糊成一片），
            // 在这一档里再挑离理想落点最近的；全都会压时才退而求其次取重叠最少的
            let best = null, bestClean = null;
            // 采样时把胶囊上下错开三档：横向链路正好横穿两枚端口徽标之间时，
            // 上下偏移往往就能落进空白区，而不是被迫缩回端口之间
            [0, -12, 12, -24, 24].forEach(dy => {
                for (let i = 3; i <= 57; i++) {
                    const pt = bezPoint(curve.a, curve.q, curve.b, i / 60);
                    const cand = { x: pt.x, y: pt.y - 13 + dy };
                    const hits = hitCount(cand, obstacles, pillW, pillH);
                    const dist = Math.hypot(pt.x - p.x, pt.y - p.y);
                    if (!best || hits * 100000 + dist < best.score) {
                        best = { score: hits * 100000 + dist, pt: pt, dy: dy };
                    }
                    if (hits === 0 && (!bestClean || dist < bestClean.d)) {
                        bestClean = { d: dist, pt: pt, dy: dy };
                    }
                }
            });
            const pick = bestClean || best;
            if (!pick) return p;
            // x / y 必须取自同一个采样点（含偏移量），否则胶囊会横向偏离这条线
            const cx2 = Math.max(pillW / 2 + 8, Math.min(W - pillW / 2 - 8, pick.pt.x));
            const cy2 = Math.max(20, Math.min(H - 18, pick.pt.y - 13 + (pick.dy || 0)));
            return { x: cx2, y: cy2 };
        }

        drawn.forEach(d => {
            const l = d.link;
            const spd = speedText(l.speed_mbps);
            // 星型链路：对端是交换机，用 b_switch / b_port（交换机侧端口名）描述
            const toSw = !!d.toSwitch;
            const swPort = String(l.b_port || '').replace(/^ifname\s+/i, '');
            const main = toSw
                ? `${spd ? spd + ' ' : ''}${l.a_port} ↔ ${swPort || tr('交换机')}`
                : `${spd ? spd + ' ' : ''}${l.a_port} ↔ ${l.b_port}`;
            const ia = linkPortIp(l.a_node, l.a_port);
            const ib = toSw ? '' : linkPortIp(l.b_node, l.b_port);
            const ipTxt = toSw
                ? (ia ? `${ia} ↔ ${(t.roce_switch || {}).mgmt_ip || ''}` : '')
                : ((ia || ib) ? `${ia || '-'} ↔ ${ib || '-'}` : '');
            const sub = l.sn ? ('SN ' + l.sn) : '';
            // 连线常态胶囊：上行速率、下行两端 IP —— 这张图的重点就是「谁和谁在哪两个地址之间连线」
            const mini = [spd ? spd + 'b/s' : '', ipTxt].filter(Boolean).join('  ·  ') || main;
            const mw = textWidth(mini, 10.5) + 26;
            const fw = Math.max(textWidth(main, 11), textWidth(ipTxt, 10),
                textWidth(sub, 9.5)) + 28;
            const fh = ipTxt ? 58 : 42;
            // 常态显示的是「速率 · 两端 IP」胶囊，避让必须按它的尺寸算：
            // 若按悬停展开的完整宽度避让，长条避让框会撞到同一排的端口徽标，
            // 导致所有采样点判为「压障碍」而把标签推到环外，看起来就不在连线上
            let lp;
            if (toSw) {
                // 星型：6 条线全部汇聚到中心交换机，若沿用「取线段中点附近」的通用策略，
                // 标签会全部挤在中心互相压住。这里把标签固定在**靠节点一侧**的近端
                // （沿线 0.34 附近），每条线各占自己的扇形区域，天然不重叠。
                const near = bezPoint(d.a, null, d.b, 0.34);
                const far = bezPoint(d.a, null, d.b, 0.60);
                /** 选一个既不压卡片/徽标、也不压已放标签的落点 */
                const usable = pt => hitCount(pt, labelObstacles, mw, 24) === 0;
                const cands = [];
                for (let s = 0.44; s >= 0.20; s -= 0.04) cands.push(bezPoint(d.a, null, d.b, s));
                cands.push(near, far);
                lp = cands.filter(usable)[0] || near;
                // 越界保护：贴着画布边缘时收回
                lp = {
                    x: Math.max(mw / 2 + 8, Math.min(W - mw / 2 - 8, lp.x)),
                    y: Math.max(20, Math.min(H - 18, lp.y - 13)),
                };
            } else {
                lp = placeLabel(d, labelObstacles, cx, cy, mw, W, H);
            }
            // 选址点若被挤到远处，再把胶囊拉回曲线上的最近点，保证它始终贴着这条线
            const pulled = toSw
                ? lp
                : pullToCurve(lp, { a: d.a, q: d.q, b: d.b }, mw, labelObstacles);
            const lx = pulled.x, ly = pulled.y;
            // 已摆好的标签也要参与后续避让：并行链路（如两节点互连两条链路）的标签极易重叠
            labelObstacles.push({ x: lx - mw / 2 - 4, y: ly - 14, w: mw + 8, h: 28 });
            const x = lx, y = ly;
            push(`<g class="nt-lbwrap" data-a="${esc(l.a_node)}" data-b="${esc(l.b_node || '')}"`
                + ` onmouseover="NTTopology.focusLink(this)" onmouseout="NTTopology.clear()">`);
            push('<g class="nt-lb-mini">');
            push(`<rect x="${x - mw / 2}" y="${y - 12}" width="${mw}" height="24" rx="12"`
                + ` style="fill:var(--nt-label-bg);stroke:var(--nt-label-bd)" stroke-width="1"/>`);
            push(`<text x="${x}" y="${y + 3.8}" text-anchor="middle" font-size="10.5" font-weight="600"`
                + ` style="fill:${d.down ? 'var(--nt-faint)' : 'var(--nt-chip-ip)'};`
                + `font-variant-numeric:tabular-nums">${esc(mini)}</text>`);
            push('</g>');
            push('<g class="nt-lb-full" filter="url(#ntsh2)">');
            push(`<rect x="${x - fw / 2}" y="${y - fh / 2}" width="${fw}" height="${fh}" rx="12"`
                + ` style="fill:var(--nt-label-bg);stroke:var(--nt-label-bd)" stroke-width="1.2"/>`);
            push(`<text x="${x}" y="${y - fh / 2 + 17}" text-anchor="middle" font-size="11" font-weight="700"`
                + ` style="fill:${d.down ? 'var(--nt-faint)' : PAL.roceInk}">${esc(main)}</text>`);
            if (ipTxt) {
                // 链路两端端口地址：直观看出这条线缆连接的是哪一段 RoCE 网段
                push(`<text x="${x}" y="${y - fh / 2 + 32}" text-anchor="middle" font-size="9.5"`
                    + ` style="fill:var(--nt-sub);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace">`
                    + `${esc(ipTxt)}</text>`);
            }
            if (sub) {
                push(`<text x="${x}" y="${y + fh / 2 - 7}" text-anchor="middle" font-size="9.5"`
                    + ` style="fill:var(--nt-faint)">${esc(sub)}</text>`);
            }
            push('</g>');
            push('</g>');
        });

        // 大集群画布很宽：给一个「可读最小宽度」（文字缩放不低于约 70%），超出交给外层横向滚动，
        // 避免整张图被压扁到文字看不清
        const minW = Math.max(720, Math.round(W * 0.7));
        const svgHtml = `<svg id="nt-svg-topo" viewBox="0 0 ${W} ${H}" class="nt-svg nt-svg-topo"`
            + ` style="min-width:${minW}px" preserveAspectRatio="xMidYMid meet">${svg.join('')}</svg>`;
        return `<div class="nt-scroll" tabindex="0" aria-label="拓扑图滚动区域">${svgHtml}</div>`
            + legendHtml(seq, links, downN, subnetKeys, isSwitchTopo, swLinks, t) + renderMgmt(t, W, H, minW);
    }

    // ---------------------------------------------------------------- 图例
    function gradientDot(grad) {
        return `<span class="nt-legend-dot" style="background:linear-gradient(135deg,${grad[0]},${grad[1]})"></span>`;
    }

    function legendHtml(seq, links, downN, subnetKeys, isSwitchTopo, swLinks, t) {
        const heads = seq.filter(n => n.is_head).length;
        const workers = seq.length - heads;
        const online = seq.filter(n => n.online).length;
        const offline = seq.length - online;
        const items = [
            gradientDot([PAL.head, PAL.head2]) + trf('主控节点 {0}', heads),
            gradientDot([PAL.work, PAL.work2]) + trf('工作节点 {0}', workers),
            `<span class="nt-legend-dot" style="background:${PAL.online}"></span>${trf('在线 {0}', online)}`,
        ];
        // 星型拓扑下「RoCE 链路」的条数应算上「节点 → 交换机」的上行，
        // 否则图上有 6 条线、图例却显示 0 条，自相矛盾
        const roceLinks = isSwitchTopo
            ? (links.length + (swLinks ? swLinks.length : 0))
            : links.length;
        items.push(`<span class="nt-legend-dot" style="background:${PAL.roce}"></span>${trf('RoCE 链路 {0}', roceLinks)}`);
        if (isSwitchTopo) {
            const sw = (t && t.roce_switch) || {};
            items.push(`<span class="nt-legend-dot" style="background:${PAL.roce};border-radius:3px"></span>`
                + trf('RoCE 交换机 {0}', sw.mgmt_ip || sw.name || ''));
        }
        if (offline) {
            items.push(`<span class="nt-legend-dot" style="background:${PAL.offline}"></span>${trf('离线 {0}', offline)}`);
        }
        if (downN) {
            items.push(`<span class="nt-legend-dot nt-legend-dash"></span>${trf('离线链路 {0}', downN)}`);
        }
        // RoCE 网段：把所有口地址归纳成 /24 网段列出来，比在图上逐个比地址更快看懂网络规划
        let subnetHtml = '';
        if (subnetKeys && subnetKeys.length) {
            subnetHtml = `<div class="nt-subnets"><span class="nt-subnets-label">${esc(trf('RoCE 网段 {0} 个', subnetKeys.length))}</span>`
                + subnetKeys.map(s => `<span class="nt-subnet">${esc(s)}</span>`).join('')
                + '</div>';
        }
        return `<div class="nt-legend">${items.join('')}`
            + `<span class="nt-legend-hint">${esc(tr('悬停节点或链路可高亮关联关系'))}</span></div>` + subnetHtml;
    }
    // ---------------------------------------------------------------- 管理网
    /**
     * 管理网 / 无线面板。
     * 画布尺寸与主拓扑完全一致（同 viewBox 宽高、同 min-width、同 max-height），
     * 因此两张图的缩放比始终相同，左右边缘与字号天然对齐。
     */
    function renderMgmt(t, W, H, minW) {
        const nodes = (t && t.nodes) || [];
        if (!nodes.length) return '';
        const sw = t.mgmt_switch || null;
        const n = nodes.length;

        const W2 = W;
        const TOP = 34;
        // 行高/行距：宽松时固定行高、把行距拉开填满画布；放不下时行高与行距同比例压缩，
        // 两种情况都精确铺满同一画布高度，保证两张画布尺寸完全一致
        let TH = 76, STEP = 0;
        const avail = Math.max(140, H - TOP * 2);
        if (n > 1) {
            // 行高上限：保证“行高 + 行距”排得下
            const maxTH = Math.min(112, (avail - 12 * (n - 1)) / n);
            if (76 + (n - 1) * 92 <= avail) {
                // 宽松：富余高度一半给行高、一半给行距（行距上限 170，剩余由居中吸收）
                const extra = avail - 76 - (n - 1) * 92;
                TH = Math.min(maxTH, 76 + extra * 0.5);
                STEP = Math.min(170, (avail - TH) / (n - 1));
            } else {
                // 紧凑：行高与行距同比例压缩
                const gap = Math.max(10, Math.min(16, (avail - 44 * n) / (n - 1)));
                TH = Math.max(36, Math.min(maxTH, (avail - (n - 1) * gap) / n));
                STEP = TH + gap;
            }
        }
        const needH = TOP * 2 + TH + Math.max(0, n - 1) * STEP;
        // 紧凑铺满时 needH 与 H 数学上相等（仅浮点尾差），0.5px 容差内直接用 H，
        // 保证两张画布尺寸严格一致；确实放不下才把画布加高
        const H2 = needH > H + 0.5 ? Math.ceil(needH) : H;
        const offsetY = Math.max(0, (H2 - needH) / 2);

        const SWX = 34;
        const SWW = Math.max(210, Math.min(300, W2 * 0.24));
        const SWH = Math.min(112, Math.max(88, TH + 34));
        const SWY = (needH - SWH) / 2;
        const TX = Math.round(W2 * 0.56);
        const TW = Math.round(W2 * 0.40);
        const hubX = SWX + SWW, hubY = SWY + SWH / 2;

        const out = [];
        const push = s => out.push(s);

        push(`<defs>`
            + `<filter id="ntsh-m" x="-25%" y="-25%" width="150%" height="170%">`
            + `<feDropShadow dx="0" dy="3" stdDeviation="6" style="flood-color:var(--nt-shadow)"/></filter>`
            + `<pattern id="ntdots-m" width="24" height="24" patternUnits="userSpaceOnUse">`
            + `<circle cx="1.5" cy="1.5" r="1.25" style="fill:var(--nt-dot)"/></pattern></defs>`);
        push(`<rect x="-200" y="0" width="${W2 + 400}" height="${H2}" rx="14" style="fill:var(--nt-canvas)"/>`);
        push(`<rect x="-200" y="0" width="${W2 + 400}" height="${H2}" rx="14" fill="url(#ntdots-m)" opacity="0.55"/>`);
        // 内容整体在画布内垂直居中
        push(`<g transform="translate(0,${offsetY})">`);

        // 扇出连线（交换机 -> 各节点 10GbE）
        nodes.forEach((nd, i) => {
            const ty = TOP + i * STEP + TH / 2;
            push(`<g class="nt-mgmt-link" data-node="${esc(nd.name)}">`);
            push(`<path d="M${hubX},${hubY} C${hubX + 130},${hubY} ${TX - 130},${ty} ${TX},${ty}"`
                + ` fill="none" stroke="${PAL.mgmt}" stroke-width="1.6" opacity="0.42"/>`);
            push(`<circle cx="${TX}" cy="${ty}" r="3.4" fill="${PAL.mgmt}"/>`);
            push('</g>');
        });
        push(`<circle cx="${hubX}" cy="${hubY}" r="4.5" fill="${PAL.mgmt}"/>`);

        // 交换机卡片
        push('<g filter="url(#ntsh-m)">');
        push(`<rect x="${SWX}" y="${SWY}" width="${SWW}" height="${SWH}" rx="12" style="fill:var(--nt-card)"/>`);
        push('</g>');
        push(`<rect x="${SWX}" y="${SWY}" width="${SWW}" height="${SWH}" rx="12" fill="none"`
            + ` stroke="${PAL.mgmt}" stroke-width="1.3"/>`);
        push(`<path d="${roundRect(SWX, SWY, SWW, 38, 12)}" fill="${PAL.mgmt}"/>`);
        push(`<rect x="${SWX}" y="${SWY + 25}" width="${SWW}" height="13" fill="${PAL.mgmt}"/>`);
        push(`<text x="${SWX + 13}" y="${SWY + 25}" font-size="13" font-weight="700" fill="#ffffff">`
            + `${esc(tr('接入交换机'))}</text>`);
        push(`<text x="${SWX + 13}" y="${SWY + SWH * 0.55}" font-size="15" font-weight="700" style="fill:var(--nt-ink)">`
            + `${esc(fitText(sw ? (sw.name || '') : tr('未识别'), 15, SWW - 26))}</text>`);
        // SysDescr 往往长达一两百字：必须按卡片宽度截断，否则文字会直接压出卡片边界
        push(`<text x="${SWX + 13}" y="${SWY + SWH * 0.73}" font-size="11" style="fill:var(--nt-sub)">`
            + `${esc(fitText(sw ? (sw.descr || '') : '', 11, SWW - 26))}</text>`);
        push(`<text x="${SWX + 13}" y="${SWY + SWH * 0.90}" font-size="11" fill="${PAL.mgmt}">`
            + `${esc(trf('接入 {0} 台节点', nodes.length))}</text>`);

        // 节点行（10GbE + WiFi）：行内两行文字的位置与字号随行高自适应
        const wifiX = TX + Math.round(TW * 0.56);
        const small = TH < 56;
        const nameFont = small ? 12 : 14;
        const ipFont = small ? 10 : 11.5;
        const nameY = TH * 0.33, ipY = TH * 0.74;
        const dotR = small ? 3.8 : 4.8;
        nodes.forEach((nd, i) => {
            const y = TOP + i * STEP;
            const mgmt = nd.mgmt || {}, wifi = nd.wifi || {};
            push(`<g class="nt-mgmt-node" data-node="${esc(nd.name)}"`
                + ` onmouseover="NTTopology.focusMgmt(this.getAttribute('data-node'))"`
                + ` onmouseout="NTTopology.clear()">`);
            push(`<rect x="${TX}" y="${y}" width="${TW}" height="${TH}" rx="10" stroke-width="1"`
                + ` style="fill:var(--nt-card);stroke:var(--nt-card-bd)"/>`);
            push(`<rect x="${TX}" y="${y + TH * 0.13}" width="3.5" height="${TH * 0.74}" rx="1.8"`
                + ` fill="${nd.is_head ? PAL.head : PAL.work}"/>`);
            push(`<circle cx="${TX + 21}" cy="${y + nameY}" r="${dotR}"`
                + ` fill="${nd.online ? PAL.online : PAL.offline}"/>`);
            const roleTxt2 = nd.is_head ? tr('主控') : tr('工作节点');
            const rw2 = textWidth(roleTxt2, 11);
            const nameFit = fitText(nd.name, nameFont, TW - 12 - rw2 - 8 - 34);
            // 速率按实际协商值标注：管理口普遍只有 1GbE，硬写 10GbE 会与后面的「1G」自相矛盾
            const mgmtSpd = mgmt.speed_mbps ? speedText(mgmt.speed_mbps) : '';
            const eth = (mgmtSpd ? mgmtSpd + 'bE' : tr('管理口')) + ' · ' + (mgmt.ipv4 || '-');
            push(`<text x="${TX + 34}" y="${y + nameY + 5}" font-size="${nameFont}" font-weight="700"`
                + ` style="fill:var(--nt-ink)">${esc(nameFit)}</text>`);
            push(`<text x="${TX + TW - 12}" y="${y + nameY + 5}" text-anchor="end" font-size="11"`
                + ` style="fill:var(--nt-faint)">${esc(roleTxt2)}</text>`);
            push(`<circle cx="${TX + 21}" cy="${y + ipY}" r="${dotR - 0.6}" fill="${PAL.mgmt}"/>`);
            push(`<text x="${TX + 32}" y="${y + ipY + 4}" font-size="${ipFont}" style="fill:var(--nt-sub)">`
                + `${esc(fitText(eth, ipFont, wifiX - 12 - (TX + 32)))}</text>`);
            push(`<circle cx="${wifiX}" cy="${y + ipY}" r="${dotR - 0.6}" fill="${PAL.wifi}"/>`);
            push(`<text x="${wifiX + 11}" y="${y + ipY + 4}" font-size="${ipFont}" style="fill:var(--nt-sub)">`
                + `${esc('WiFi · ' + (wifi.ipv4 || tr('未连接')))}</text>`);
            push('</g>');
        });
        push('</g>');

        return `<div class="nt-mgmt">`
            + `<div class="nt-mgmt-head">${icon('world')}${esc(tr('管理网络 / 无线'))}`
            + `<span class="nt-mgmt-sub">${esc(tr('所有节点的管理口与管理交换机同网段；WiFi 为独立无线网络'))}</span></div>`
            + `<svg id="nt-svg-mgmt" viewBox="0 0 ${W2} ${H2}" class="nt-svg nt-svg-mgmt"`
            + ` style="min-width:${minW}px" preserveAspectRatio="xMidYMid meet">${out.join('')}</svg></div>`;
    }

    // ---------------------------------------------------------------- 交互
    function focusMgmt(name) {
        const svg = document.getElementById('nt-svg-mgmt');
        if (!svg) return;
        svg.querySelectorAll('.nt-active').forEach(e => e.classList.remove('nt-active'));
        if (!name) { svg.classList.remove('nt-dim'); return; }
        svg.classList.add('nt-dim');
        svg.querySelectorAll('[data-node]').forEach(e => {
            if (e.getAttribute('data-node') === name) e.classList.add('nt-active');
        });
    }

    /** 取消所有高亮（两个画布一起处理） */
    function clearAll() {
        ['nt-svg-topo', 'nt-svg-mgmt'].forEach(id => {
            const svg = document.getElementById(id);
            if (!svg) return;
            svg.classList.remove('nt-dim');
            svg.querySelectorAll('.nt-active').forEach(e => e.classList.remove('nt-active'));
        });
    }

    window.NTTopology = {
        render: renderTopology,
        focus: focusNode,
        focusLink: focusLink,
        focusMgmt: focusMgmt,
        clear: clearAll,
    };

    // ---------------------------------------------------------------- 词条
    if (window.I18N) I18N.extend({
        '主控': 'Head',
        '工作节点': 'Worker',
        '未识别对端': 'Peer unknown',
        '无连接': 'No link',
        '节点在线': 'Nodes online',
        'RoCE 链路 {0} 条': '{0} RoCE links',
        '链路总带宽 {0}': 'Total {0}',
        '主控节点 {0}': 'Head {0}',
        '工作节点 {0}': 'Worker {0}',
        '在线 {0}': 'Online {0}',
        '离线 {0}': 'Offline {0}',
        '离线链路 {0}': '{0} down link(s)',
        '悬停节点或链路可高亮关联关系': 'Hover a node or link to highlight its relations',
        'RoCE {0}/{1} 口': 'RoCE {0}/{1} ports',
        '未配置 IP': 'no IP',
        'RoCE 网段 {0} 个': '{0} RoCE subnets',
        '{0} 个端口 · {1} 条上行': '{0} ports · {1} uplinks',
        '上行总带宽 {0}': 'Uplink total {0}',
        'RoCE 上行': 'RoCE uplink',
        '已连接': 'Connected',
        '工作': 'Worker',
    });
})();
