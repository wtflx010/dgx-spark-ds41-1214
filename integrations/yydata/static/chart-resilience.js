/**
 * 图表韧性兜底（全局，覆盖所有 echarts 页面）。
 *
 * 为什么需要它：ECharts 画布是固定像素，容器尺寸变化必须手动 resize。而实例通常
 * 在页面首帧就建好，此时容器可能还是 0 宽（真机刷新 / 侧栏开合冻结 body /
 * 地址栏收起 / 预渲染标签页 / 卡片折起）—— 画布会停在默认 100px 甚至 0，
 * 之后没有任何人再 resize，表现为「曲线图刷不出来」。
 *
 * 本模块不关心各页面建什么图，只做一件事：盯住所有已存在的 echarts 容器
 * （ECharts 会给容器打 `_echarts_instance_` 属性，可精确枚举），尺寸一变就 resize。
 * 页面侧只需在建图后调用 window.ChartResilience.kick()。
 *
 * 全部幂等 + 尺寸去重；容器 0 宽时跳过（避免把画布 resize 成 0）。
 */
(function () {
    'use strict';

    if (typeof window === 'undefined') return;

    const last = new Map();          // dom -> 'WxH'
    let raf = null;
    let healTimer = null;

    // 侧栏冻结期间（body fixed）测到的尺寸不可靠，不写记录，解冻后统一重排
    function frozen() {
        return document.body.classList.contains('sidebar-open');
    }

    function fit() {
        if (typeof window.echarts === 'undefined') return;
        const freeze = frozen();
        document.querySelectorAll('[_echarts_instance_]').forEach(dom => {
            const w = dom.clientWidth | 0, h = dom.clientHeight | 0;
            if (!w || !h || freeze) { last.delete(dom); return; }
            const sz = w + 'x' + h;
            if (last.get(dom) === sz) return;
            last.set(dom, sz);
            const inst = window.echarts.getInstanceByDom(dom);
            if (inst && !(inst.isDisposed && inst.isDisposed())) {
                // 「双击式」resize：echarts/zrender 内部也按尺寸去重，尺寸未变时 resize 是空调用，
                // 而画布可能已被系统释放成空白/0 —— 先 +1 再回原值可强制重建画布并重绘
                try {
                    inst.resize({ width: w + 1, height: h });
                    inst.resize({ width: w, height: h });
                } catch (e) { /* ignore */ }
            }
        });
    }

    // 补几帧 + 定时器兜底：真机 rAF 会被节流，光靠 rAF 会漏拍
    function kick() {
        if (raf) return;
        raf = requestAnimationFrame(() => { raf = null; fit(); });
        [80, 240, 600].forEach(ms => setTimeout(() => { if (!document.hidden) fit(); }, ms));
    }

    // 强制重排：不看尺寸去重，用于「后台 → 前台」等画布可能已失效的场景
    // （后台期间系统会释放 canvas backing store，回前台后 canvas 是空的；
    //  此时容器尺寸往往没变，靠去重的 fit() 会整拍跳过 → 永久空白）
    function force() {
        last.clear();
        fit();
        [0, 120, 400, 900, 1800, 3200].forEach(ms => setTimeout(() => {
            if (!document.hidden) { last.clear(); fit(); }
        }, ms));
    }

    // 布局事件：强制清掉尺寸记录再重排，去重不吃掉恢复
    function onLayout() { last.clear(); kick(); }

    window.addEventListener('resize', fit);
    window.addEventListener('orientationchange', fit);
    window.addEventListener('layoutchange', onLayout);
    window.addEventListener('focus', force);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) force(); });
    document.addEventListener('pageshow', force);
    document.addEventListener('resume', force);
    document.addEventListener('freeze', () => last.clear());
    if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', fit);
        window.visualViewport.addEventListener('scroll', fit);
    }

    // 兜底自愈：任何事件钩子被真机整拍漏掉时，1.5s 内仍会补回
    healTimer = setInterval(() => { if (!document.hidden) fit(); }, 1500);
    window.addEventListener('beforeunload', () => clearInterval(healTimer));

    /* ==================== 窄屏图表排版收敛 ====================
     * 各页图表 option 是按桌面宽度调的（grid.left 52–106px、图例 12px、坐标轴 11–12px），
     * 到 390px 屏上左右各占掉一半画布，x 轴日期互相重叠、图例挤成两行。
     * 这里只做「只降不升」的收敛（字号取小、grid 内边距收到 8px 并 containLabel），
     * 不动系列、颜色、tooltip 文案，避免改变各页图表语义。
     * 页面若显式给容器加 data-chart-desktop，可跳过本收敛。
     */
    const NARROW = '(max-width: 768px)';

    function narrow() {
        try { return window.matchMedia(NARROW).matches; } catch (e) { return window.innerWidth <= 768; }
    }

    function tuneAxis(axis, horizontal) {
        if (!axis) return axis;
        const list = Array.isArray(axis) ? axis : [axis];
        const out = list.map(a => {
            if (!a || typeof a !== 'object') return a;
            const next = Object.assign({}, a);
            const al = Object.assign({}, a.axisLabel || {});
            if (!(Number(al.fontSize) > 0) || Number(al.fontSize) > 10) al.fontSize = 10;
            if (horizontal) al.hideOverlap = true;
            next.axisLabel = al;
            if (a.name) {
                next.nameTextStyle = Object.assign({ fontSize: 10 }, a.nameTextStyle || {});
                next.nameGap = Math.min(Number(a.nameGap) || 12, 8);
            }
            return next;
        });
        return Array.isArray(axis) ? out : out[0];
    }

    function tuneOption(option) {
        if (!option || typeof option !== 'object' || !narrow()) return option;
        const o = Object.assign({}, option);

        if (o.grid && !Array.isArray(o.grid)) {
            o.grid = Object.assign({}, o.grid, {
                left: 8,
                right: 8,
                containLabel: true,
            });
            if (Number(o.grid.top) < 30) o.grid.top = 30;
            if (Number(o.grid.bottom) < 26) o.grid.bottom = 26;
        }

        if (o.legend) {
            const lg = Array.isArray(o.legend) ? o.legend : [o.legend];
            const tuned = lg.map(item => {
                if (!item || typeof item !== 'object') return item;
                const next = Object.assign({}, item);
                next.textStyle = Object.assign({ fontSize: 10.5 }, item.textStyle || {});
                if (!(Number(item.textStyle && item.textStyle.fontSize) > 0)
                    || Number(item.textStyle.fontSize) > 10.5) {
                    next.textStyle.fontSize = 10.5;
                }
                next.itemWidth = Math.min(Number(item.itemWidth) || 12, 9);
                next.itemHeight = Math.min(Number(item.itemHeight) || 8, 8);
                next.itemGap = Math.min(Number(item.itemGap) || 12, 9);
                return next;
            });
            o.legend = Array.isArray(o.legend) ? tuned : tuned[0];
        }

        o.xAxis = tuneAxis(o.xAxis, true);
        o.yAxis = tuneAxis(o.yAxis, false);

        if (o.title) {
            const t = Object.assign({}, o.title);
            const ts = Object.assign({}, t.textStyle || {});
            if (!(Number(ts.fontSize) > 0) || Number(ts.fontSize) > 13) ts.fontSize = 13;
            t.textStyle = ts;
            o.title = t;
        }

        if (o.tooltip) {
            const mapTip = (tip) => {
                if (!tip || typeof tip !== 'object') return tip;
                const next = Object.assign({}, tip);
                // confine：浮层不出画布（窄屏上固定在手指附近会盖住坐标轴/整屏）
                if (next.confine === undefined) next.confine = true;
                const ts = Object.assign({}, next.textStyle || {});
                if (!(Number(ts.fontSize) > 0) || Number(ts.fontSize) > 11.5) ts.fontSize = 11.5;
                next.textStyle = ts;
                return next;
            };
            o.tooltip = Array.isArray(o.tooltip) ? o.tooltip.map(mapTip) : mapTip(o.tooltip);
        }

        if (Array.isArray(o.dataZoom)) {
            o.dataZoom = o.dataZoom.map(z => (z && z.type === 'slider')
                ? Object.assign({}, z, { height: 16, bottom: 4 })
                : z);
        }
        return o;
    }

    /**
     * 给实例的 setOption 套一层窄屏收敛。必须在页面建图之前装好钩子，
     * 所以这里改写 echarts.init（本文件在 index.html 里先于各页面脚本加载）。
     */
    function installChartTuning() {
        if (!window.echarts || window.echarts.__mobileTuned) return;
        const origInit = window.echarts.init;
        window.echarts.init = function (dom) {
            const inst = origInit.apply(this, arguments);
            if (inst && !inst.__mobileTuned) {
                inst.__mobileTuned = true;
                const origSet = inst.setOption;
                inst.setOption = function (option, notMerge, lazy) {
                    const skip = dom && dom.dataset && dom.dataset.chartDesktop === '1';
                    return origSet.call(this, skip ? option : tuneOption(option), notMerge, lazy);
                };
            }
            return inst;
        };
        window.echarts.__mobileTuned = true;
    }

    // echarts 由 index.html 里的 <script> 先加载；这里兜一层定时重试，避免顺序变动导致钩子没装上
    if (window.echarts) {
        installChartTuning();
    } else {
        let tries = 0;
        const t = setInterval(() => {
            tries += 1;
            if (window.echarts) {
                installChartTuning();
                clearInterval(t);
            } else if (tries > 40) {
                clearInterval(t);
            }
        }, 100);
    }

    window.ChartResilience = { kick, fit, onLayout, force, tuneOption };
})();
