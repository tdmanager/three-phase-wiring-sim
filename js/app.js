/**
 * 三相四线错接线解析仿真程序 - 前端视图控制器与高精度 SVG 六角图渲染引擎
 */

import {
  analyzeWiring,
  calculateEnergyRecovery,
  diagnoseWiring,
  FAULT_PRESETS,
  generateQuizQuestion,
  gradeQuizSubmission,
  normalizeAngle180
} from './phasor-engine.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const DEG_TO_RAD = Math.PI / 180;

// 三元件专属高对比度工业配色
const ELEMENT_COLORS = [
  { u: '#d97706', i: '#b45309', arc: 'rgba(217, 119, 6, 0.22)' },
  { u: '#16a34a', i: '#15803d', arc: 'rgba(22, 163, 74, 0.22)' },
  { u: '#dc2626', i: '#b91c1c', arc: 'rgba(220, 38, 38, 0.22)' }
];

// 全局应用状态
const state = {
  phaseSequence: 'ABC',
  phiDeg: 30,
  nominalU: 220,
  nominalI: 5,
  neutralOpen: false,
  voltages: ['Ua', 'Ub', 'Uc'],
  currents: ['+Ia', '+Ib', '+Ic'],
  meteredKwh: 1200,
  tariff: 0.65,
  currentAnalysis: null,

  // 反向查错状态
  reverseMode: 'angles',
  lastReverseCandidates: [],

  // 预设过滤
  presetCategory: 'ALL',

  // 盲测考核状态
  quizQuestion: null,
  quizStats: {
    total: 0,
    passed: 0,
    streak: 0
  }
};

/**
 * 电气相位角 α (°) 转 SVG 屏幕坐标
 * α = 0° 对应 12 点钟正上方；α > 0° 逆时针（超前）；α < 0° 顺时针（滞后）
 */
function polarToScreen(cx, cy, radius, angleDeg) {
  const rad = angleDeg * DEG_TO_RAD;
  return {
    x: cx - radius * Math.sin(rad),
    y: cy - radius * Math.cos(rad)
  };
}

/**
 * 创建 SVG DOM 元素辅助函数
 */
function createSvgEl(tag, attrs = {}, textContent = null) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  if (textContent !== null) {
    el.textContent = textContent;
  }
  return el;
}

/**
 * 绘制带实心多边形箭头的相量线段（无需依赖 defs marker ID，彻底避免多 SVG 冲突）
 */
function drawPhasorVector(group, cx, cy, radius, angleDeg, options = {}) {
  const {
    color = '#0f172a',
    strokeWidth = 2.6,
    dashArray = null,
    arrowLen = 11,
    arrowHalfWidth = 4.6,
    opacity = 1
  } = options;

  const tip = polarToScreen(cx, cy, radius, angleDeg);
  const shaftEnd = polarToScreen(cx, cy, Math.max(0, radius - arrowLen * 0.75), angleDeg);

  const lineAttrs = {
    x1: cx.toFixed(2),
    y1: cy.toFixed(2),
    x2: shaftEnd.x.toFixed(2),
    y2: shaftEnd.y.toFixed(2),
    stroke: color,
    'stroke-width': strokeWidth,
    'stroke-linecap': 'round',
    opacity
  };
  if (dashArray) lineAttrs['stroke-dasharray'] = dashArray;
  group.appendChild(createSvgEl('line', lineAttrs));

  // 计算箭头底边两侧顶点
  const dx = tip.x - cx;
  const dy = tip.y - cy;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const px = -uy;
  const py = ux;

  const baseX = tip.x - ux * arrowLen;
  const baseY = tip.y - uy * arrowLen;
  const leftX = baseX + px * arrowHalfWidth;
  const leftY = baseY + py * arrowHalfWidth;
  const rightX = baseX - px * arrowHalfWidth;
  const rightY = baseY - py * arrowHalfWidth;

  const points = `${tip.x.toFixed(2)},${tip.y.toFixed(2)} ${leftX.toFixed(2)},${leftY.toFixed(2)} ${rightX.toFixed(2)},${rightY.toFixed(2)}`;
  group.appendChild(
    createSvgEl('polygon', {
      points,
      fill: color,
      opacity
    })
  );

  return tip;
}

/**
 * 生成从电压角 uDeg 到电流角 iDeg 的最短夹角圆弧 SVG Path
 */
function buildAngleArcPath(cx, cy, r, uDeg, iDeg) {
  const diff = normalizeAngle180(iDeg - uDeg); // >0 意味着 i 在 u 逆时针方向
  if (Math.abs(diff) < 0.8) return null;

  const start = polarToScreen(cx, cy, r, uDeg);
  const end = polarToScreen(cx, cy, r, uDeg + diff);
  const largeArcFlag = Math.abs(diff) > 180 ? 1 : 0;
  // 在 x = cx - R*sin(α), y = cy - R*cos(α) 坐标系中，α 增大为逆时针（SVG sweep-flag = 0）
  const sweepFlag = diff > 0 ? 0 : 1;

  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArcFlag} ${sweepFlag} ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

/**
 * 渲染高精度六角图相量 SVG
 * @param {SVGElement} svgEl 目标 SVG 节点
 * @param {Object} analysis analyzeWiring 返回结果
 * @param {{blindMode?: boolean}} options 渲染选项（blindMode=true 时隐藏真实相别答案）
 */
function renderPhasorSvg(svgEl, analysis, options = {}) {
  const blindMode = Boolean(options.blindMode);
  svgEl.innerHTML = '';

  const cx = 280;
  const cy = 280;
  const rVoltage = 190;
  const rCurrent = 138;

  // 1. 背景极坐标刻度盘与同心圆
  const gridGroup = createSvgEl('g', { class: 'svg-grid' });
  [0.5, 0.866, 1.0].forEach((ratio, idx) => {
    gridGroup.appendChild(
      createSvgEl('circle', {
        cx,
        cy,
        r: (rVoltage * ratio).toFixed(1),
        fill: 'none',
        stroke: idx === 2 ? '#cbd5e1' : '#e2e8f0',
        'stroke-width': idx === 2 ? 1.4 : 1,
        'stroke-dasharray': idx === 1 ? '4 4' : 'none'
      })
    );
  });

  // 每 30° 绘制极轴辐射线与顺时针滞后角度刻度
  for (let lagDeg = 0; lagDeg < 360; lagDeg += 30) {
    const elecDeg = -lagDeg; // 顺时针滞后角对应负向电气角
    const outer = polarToScreen(cx, cy, rVoltage + 8, elecDeg);
    gridGroup.appendChild(
      createSvgEl('line', {
        x1: cx,
        y1: cy,
        x2: outer.x.toFixed(1),
        y2: outer.y.toFixed(1),
        stroke: '#e2e8f0',
        'stroke-width': 1
      })
    );

    const labelPos = polarToScreen(cx, cy, rVoltage + 24, elecDeg);
    gridGroup.appendChild(
      createSvgEl(
        'text',
        {
          x: labelPos.x.toFixed(1),
          y: (labelPos.y + 4).toFixed(1),
          'text-anchor': 'middle',
          fill: '#94a3b8',
          'font-size': '10.5',
          'font-family': 'monospace'
        },
        `${lagDeg}°`
      )
    );
  }

  // 左上角标注逆时针旋转角速度 ω
  gridGroup.appendChild(
    createSvgEl(
      'text',
      {
        x: 22,
        y: 28,
        fill: '#475569',
        'font-size': '12',
        'font-weight': '600'
      },
      '↺ ω (逆时针超前 / 顺时针滞后)'
    )
  );
  svgEl.appendChild(gridGroup);

  // 2. 绘制三相正反六角形参考虚线骨架 (±Ua, ±Ub, ±Uc)
  const refGroup = createSvgEl('g', { class: 'svg-ref-hexagram' });
  const refPhases = [
    { pos: 'Ua', neg: '-Ua', deg: analysis.referencePhasors.Ua.angleDeg },
    { pos: 'Ub', neg: '-Ub', deg: analysis.referencePhasors.Ub.angleDeg },
    { pos: 'Uc', neg: '-Uc', deg: analysis.referencePhasors.Uc.angleDeg }
  ];

  refPhases.forEach((p) => {
    const p1 = polarToScreen(cx, cy, rVoltage, p.deg);
    const p2 = polarToScreen(cx, cy, rVoltage, p.deg + 180);
    refGroup.appendChild(
      createSvgEl('line', {
        x1: p1.x.toFixed(1),
        y1: p1.y.toFixed(1),
        x2: p2.x.toFixed(1),
        y2: p2.y.toFixed(1),
        stroke: '#94a3b8',
        'stroke-width': 1.3,
        'stroke-dasharray': '5 4'
      })
    );

    const lblPos = polarToScreen(cx, cy, rVoltage + 42, p.deg);
    const lblNeg = polarToScreen(cx, cy, rVoltage + 42, p.deg + 180);
    refGroup.appendChild(
      createSvgEl(
        'text',
        {
          x: lblPos.x.toFixed(1),
          y: (lblPos.y + 4).toFixed(1),
          'text-anchor': 'middle',
          fill: '#334155',
          'font-size': '12',
          'font-weight': '700'
        },
        `[${p.pos}]`
      )
    );
    refGroup.appendChild(
      createSvgEl(
        'text',
        {
          x: lblNeg.x.toFixed(1),
          y: (lblNeg.y + 4).toFixed(1),
          'text-anchor': 'middle',
          fill: '#94a3b8',
          'font-size': '11'
        },
        `[${p.neg}]`
      )
    );
  });
  svgEl.appendChild(refGroup);

  // 3. 若表计零线断线且发生星点漂移，绘制 U_O'N 漂移向量
  if (analysis.neutralShift.active && analysis.neutralShift.puMag > 1e-4) {
    const nGroup = createSvgEl('g', { class: 'svg-neutral-shift' });
    const nRadius = analysis.neutralShift.puMag * rVoltage;
    const tip = drawPhasorVector(
      nGroup,
      cx,
      cy,
      nRadius,
      analysis.neutralShift.angleDeg,
      {
        color: '#7c3aed',
        strokeWidth: 2.2,
        dashArray: '4 3',
        arrowLen: 9
      }
    );
    nGroup.appendChild(
      createSvgEl(
        'text',
        {
          x: (tip.x + 8).toFixed(1),
          y: (tip.y - 6).toFixed(1),
          fill: '#6d28d9',
          'font-size': '11.5',
          'font-weight': '700'
        },
        `U_O'N (${analysis.neutralShift.voltMag.toFixed(0)}V)`
      )
    );
    svgEl.appendChild(nGroup);
  }

  // 4. 绘制各元件夹角圆弧扇区
  const arcGroup = createSvgEl('g', { class: 'svg-angle-arcs' });
  analysis.elements.forEach((el, idx) => {
    if (!el.active) return;
    const arcRadius = 42 + idx * 16;
    const pathD = buildAngleArcPath(cx, cy, arcRadius, el.uAngleDeg, el.iAngleDeg);
    if (pathD) {
      arcGroup.appendChild(
        createSvgEl('path', {
          d: pathD,
          fill: 'none',
          stroke: ELEMENT_COLORS[idx].u,
          'stroke-width': 2,
          'stroke-dasharray': '2 2',
          opacity: 0.75
        })
      );
      const midDeg = el.uAngleDeg + normalizeAngle180(el.iAngleDeg - el.uAngleDeg) * 0.5;
      const midPos = polarToScreen(cx, cy, arcRadius + 10, midDeg);
      arcGroup.appendChild(
        createSvgEl(
          'text',
          {
            x: midPos.x.toFixed(1),
            y: (midPos.y + 3).toFixed(1),
            'text-anchor': 'middle',
            fill: ELEMENT_COLORS[idx].i,
            'font-size': '10',
            'font-weight': '700'
          },
          `${Math.abs(el.angleDiff180).toFixed(0)}°`
        )
      );
    }
  });
  svgEl.appendChild(arcGroup);

  // 5. 绘制实际电压相量 (U1, U2, U3) 与电流相量 (I1, I2, I3)，含重合防遮挡偏移
  const vectorGroup = createSvgEl('g', { class: 'svg-vectors' });
  const angleRegistry = [];

  const placeLabelOffset = (angleDeg, baseRadius) => {
    const sameAngleCount = angleRegistry.filter(
      (a) => Math.abs(normalizeAngle180(a - angleDeg)) < 4
    ).length;
    angleRegistry.push(angleDeg);
    return polarToScreen(cx, cy, baseRadius + sameAngleCount * 15, angleDeg);
  };

  analysis.elements.forEach((el, idx) => {
    const palette = ELEMENT_COLORS[idx];

    // 电压向量
    if (el.uPuMag > 1e-4) {
      const rU = el.uPuMag * rVoltage;
      drawPhasorVector(vectorGroup, cx, cy, rU, el.uAngleDeg, {
        color: palette.u,
        strokeWidth: 3.0,
        arrowLen: 12,
        arrowHalfWidth: 5
      });

      const uText = blindMode ? `U${el.index}` : `U${el.index}(${el.uTerm})`;
      const lbl = placeLabelOffset(el.uAngleDeg, rU - 18);
      vectorGroup.appendChild(
        createSvgEl(
          'text',
          {
            x: lbl.x.toFixed(1),
            y: (lbl.y + 4).toFixed(1),
            'text-anchor': 'middle',
            fill: palette.u,
            'font-size': '12',
            'font-weight': '700',
            stroke: '#ffffff',
            'stroke-width': '3',
            'paint-order': 'stroke'
          },
          uText
        )
      );
    }

    // 电流向量
    if (el.iPuMag > 1e-4) {
      drawPhasorVector(vectorGroup, cx, cy, rCurrent, el.iAngleDeg, {
        color: palette.i,
        strokeWidth: 2.3,
        arrowLen: 10,
        arrowHalfWidth: 4.2
      });

      const iText = blindMode ? `I${el.index}` : `I${el.index}(${el.iTerm})`;
      const lbl = placeLabelOffset(el.iAngleDeg, rCurrent + 15);
      vectorGroup.appendChild(
        createSvgEl(
          'text',
          {
            x: lbl.x.toFixed(1),
            y: (lbl.y + 4).toFixed(1),
            'text-anchor': 'middle',
            fill: palette.i,
            'font-size': '11.5',
            'font-weight': '700',
            stroke: '#ffffff',
            'stroke-width': '3',
            'paint-order': 'stroke'
          },
          iText
        )
      );
    }
  });

  // 中心中性点圆心标记
  vectorGroup.appendChild(
    createSvgEl('circle', {
      cx,
      cy,
      r: 4.5,
      fill: '#0f172a',
      stroke: '#ffffff',
      'stroke-width': 1.5
    })
  );
  svgEl.appendChild(vectorGroup);
}

/**
 * 更新主仿真工作台全部视图组件
 */
function updateWorkbenchUI() {
  const analysis = analyzeWiring({
    phaseSequence: state.phaseSequence,
    phiDeg: state.phiDeg,
    nominalU: state.nominalU,
    nominalI: state.nominalI,
    voltages: state.voltages,
    currents: state.currents,
    neutralOpen: state.neutralOpen
  });
  state.currentAnalysis = analysis;

  // 顶部状态栏徽章
  const seqBadge = document.getElementById('headerSeqBadge');
  seqBadge.textContent = state.phaseSequence === 'ABC' ? '正相序 ABC' : '逆相序 ACB';
  seqBadge.className = `status-pill ${state.phaseSequence === 'ABC' ? '' : 'status-warn'}`;

  const stateBadge = document.getElementById('headerMeterState');
  stateBadge.textContent = analysis.totals.meterState;
  if (analysis.totals.isStopped || analysis.totals.isReversed) {
    stateBadge.className = 'status-pill status-danger';
  } else if (
    analysis.totals.correctionFactorK !== null &&
    Math.abs(analysis.totals.correctionFactorK - 1) > 1e-4
  ) {
    stateBadge.className = 'status-pill status-warn';
  } else {
    stateBadge.className = 'status-pill status-normal';
  }

  // 左侧参数读数同步
  document.getElementById('phiSlider').value = String(state.phiDeg);
  document.getElementById('phiInput').value = String(state.phiDeg);
  document.getElementById('cosPhiVal').textContent = analysis.trig.cosPhi.toFixed(4);
  document.getElementById('sinPhiVal').textContent = analysis.trig.sinPhi.toFixed(4);
  document.getElementById('loadNatureBadge').textContent = analysis.trig.loadNature;
  document.getElementById('neutralOpenToggle').checked = state.neutralOpen;
  document.getElementById('neutralStatusHint').textContent = analysis.neutralShift.warning;

  document.querySelectorAll('[data-seq]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.seq === state.phaseSequence);
  });
  document.querySelectorAll('[data-phi]').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.phi) === state.phiDeg);
  });

  ['u1Select', 'u2Select', 'u3Select'].forEach((id, i) => {
    document.getElementById(id).value = state.voltages[i];
  });
  ['i1Select', 'i2Select', 'i3Select'].forEach((id, i) => {
    document.getElementById(id).value = state.currents[i];
  });

  // 端子排直观视图
  const stripEl = document.getElementById('terminalStripView');
  const normalU = ['Ua', 'Ub', 'Uc'];
  const normalI = ['+Ia', '+Ib', '+Ic'];
  stripEl.innerHTML = [0, 1, 2]
    .map((idx) => {
      const isFault =
        state.voltages[idx] !== normalU[idx] || state.currents[idx] !== normalI[idx];
      return `
        <div class="term-cell ${isFault ? 'fault' : ''}">
          <span class="t-title">元件${idx + 1} [T${idx * 3 + 1}~T${idx * 3 + 3}]</span>
          <span class="t-val">${state.voltages[idx]} / ${state.currents[idx]}</span>
        </div>
      `;
    })
    .concat([
      `<div class="term-cell ${state.neutralOpen ? 'fault' : ''}">
        <span class="t-title">零线端子 [T10/11]</span>
        <span class="t-val">${state.neutralOpen ? 'OPEN 断线' : 'N 完好'}</span>
      </div>`
    ])
    .join('');

  // 渲染主 SVG 六角图
  renderPhasorSvg(document.getElementById('mainPhasorSvg'), analysis, { blindMode: false });

  // 渲染分元件相角功率表
  const tbody = document.getElementById('elementTableBody');
  tbody.innerHTML = analysis.elements
    .map((el) => {
      let badgeCls = 'state-zero';
      if (el.powerW > 1e-4) badgeCls = 'state-pos';
      else if (el.powerW < -1e-4) badgeCls = 'state-neg';

      const lagStr = el.active ? `${el.lagAngle360.toFixed(1)}°` : '--';
      const cosStr = el.active ? el.cosTheta.toFixed(4) : '0.0000';
      return `
        <tr>
          <td><strong>第 ${el.index} 元件</strong></td>
          <td>${el.uTerm} / ${el.iTerm}</td>
          <td>${el.uVolt.toFixed(1)}V · ${el.iAmp.toFixed(2)}A</td>
          <td>${lagStr}</td>
          <td>${cosStr}</td>
          <td>${el.powerW.toFixed(2)}</td>
          <td><span class="state-badge ${badgeCls}">${el.status}</span></td>
        </tr>
      `;
    })
    .join('');

  // 渲染公式推导与 KPI
  document.getElementById('fExpr1').textContent = analysis.elements[0].symbolicExpr;
  document.getElementById('fExpr2').textContent = analysis.elements[1].symbolicExpr;
  document.getElementById('fExpr3').textContent = analysis.elements[2].symbolicExpr;
  document.getElementById('fExprTotal').textContent = analysis.totals.symbolicFormula;
  document.getElementById('fExprDecimal').textContent = analysis.totals.decimalFormula;

  document.getElementById('kpiPerr').textContent = `${analysis.totals.pErrW.toFixed(2)} W`;
  document.getElementById('kpiPtrue').textContent = `${analysis.totals.pTrueW.toFixed(2)} W`;

  const kEl = document.getElementById('kpiKFactor');
  if (analysis.totals.correctionFactorK === null) {
    kEl.textContent = '∞ (表停走)';
  } else {
    kEl.textContent = analysis.totals.correctionFactorK.toFixed(4);
  }

  const errEl = document.getElementById('kpiErrorPct');
  if (analysis.totals.errorRatePct === null) {
    errEl.textContent = 'N/A (cosφ=0)';
  } else {
    const sign = analysis.totals.errorRatePct > 0 ? '+' : '';
    errEl.textContent = `${sign}${analysis.totals.errorRatePct.toFixed(2)}%`;
  }

  // 工程诊断结论摘要
  const diagNote = document.getElementById('workbenchDiagnosisNote');
  if (analysis.totals.isStopped) {
    diagNote.innerHTML =
      '<strong>工程诊断结论：</strong>当前错接线造成三元件有功功率代数和为零（或无有效回路），<strong>电能表完全停走</strong>。现场追补电量需调用无功电能表读数或负荷录波曲线折算。';
  } else if (analysis.totals.isReversed) {
    diagNote.innerHTML = `<strong>工程诊断结论：</strong>当前总计量功率为负值，<strong>电能表反向倒走</strong>，更正系数 K = ${analysis.totals.correctionFactorK.toFixed(4)}。若安装止逆器则字轮停走，若为双向电子表则反向有功寄存器走字。`;
  } else if (Math.abs(analysis.totals.correctionFactorK - 1) < 1e-4) {
    diagNote.innerHTML =
      '<strong>工程诊断结论：</strong>当前合成有功功率与标准三相真实功率相等（K = 1.0000），电能计量准确无差错。';
  } else {
    const actionWord = analysis.totals.correctionFactorK > 1 ? '少计电量（应向用户追补）' : '多计电量（应向用户退补）';
    diagNote.innerHTML = `<strong>工程诊断结论：</strong>电能表处于正向异常计量状态，属于<strong>${actionWord}</strong>，更正系数 K = ${analysis.totals.correctionFactorK.toFixed(4)}。`;
  }

  updateRecoveryUI();
}

/**
 * 更新追补电量与电费核算面板
 */
function updateRecoveryUI() {
  if (!state.currentAnalysis) return;
  const rec = calculateEnergyRecovery(
    state.currentAnalysis.totals.correctionFactorK,
    state.meteredKwh,
    state.tariff
  );

  const trueEl = document.getElementById('recTrueKwh');
  const deltaEl = document.getElementById('recDeltaKwh');
  const feeEl = document.getElementById('recDeltaFee');
  const warnEl = document.getElementById('recWarningNote');

  if (!rec.valid) {
    trueEl.textContent = '无法直接折算';
    deltaEl.textContent = '需旁路佐证核定';
    feeEl.textContent = '--';
    warnEl.textContent = rec.reason;
    return;
  }

  const dSign = rec.deltaKwh > 0 ? '+' : '';
  const fSign = rec.deltaFee > 0 ? '+' : '';
  trueEl.textContent = `${rec.trueKwh.toFixed(2)} kWh`;
  deltaEl.textContent = `${dSign}${rec.deltaKwh.toFixed(2)} kWh`;
  feeEl.textContent = `${fSign}${rec.deltaFee.toFixed(2)} 元`;
  warnEl.textContent = rec.warning;
}

/**
 * 载入指定错接线配置至主工作台并跳转
 */
function loadWiringToWorkbench(cfg, switchTab = true) {
  state.phaseSequence = cfg.phaseSequence || 'ABC';
  if (typeof cfg.phiDeg === 'number') state.phiDeg = cfg.phiDeg;
  state.neutralOpen = Boolean(cfg.neutralOpen);
  state.voltages = [...cfg.voltages];
  state.currents = [...cfg.currents];

  updateWorkbenchUI();
  if (switchTab) {
    activateTab('workbench');
  }
}

/**
 * 切换顶部四大主标签页
 */
function activateTab(tabName) {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `tab-${tabName}`);
  });
}

/**
 * 初始化典型错接线案例库卡片与快捷下拉框
 */
function initPresetsLibrary() {
  const quickSelect = document.getElementById('quickPresetSelect');
  FAULT_PRESETS.forEach((p) => {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name;
    quickSelect.appendChild(opt);
  });

  quickSelect.addEventListener('change', () => {
    const found = FAULT_PRESETS.find((p) => p.id === quickSelect.value);
    if (found) {
      loadWiringToWorkbench(found, false);
    }
  });

  renderPresetCards();

  document.getElementById('presetCategoryBar').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cat]');
    if (!btn) return;
    state.presetCategory = btn.dataset.cat;
    document.querySelectorAll('#presetCategoryBar .chip-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.cat === state.presetCategory);
    });
    renderPresetCards();
  });
}

function renderPresetCards() {
  const container = document.getElementById('presetsGridContainer');
  const filtered =
    state.presetCategory === 'ALL'
      ? FAULT_PRESETS
      : FAULT_PRESETS.filter((p) => p.category === state.presetCategory);

  container.innerHTML = filtered
    .map(
      (p) => `
      <article class="preset-card">
        <div>
          <div class="card-top-meta">
            <span class="badge-tag">${p.category}</span>
            <span class="caption-note">${p.phaseSequence === 'ABC' ? '正相序' : '逆相序'}${p.neutralOpen ? ' · 零线断线' : ''}</span>
          </div>
          <h3>${p.name}</h3>
          <div class="preset-wiring-tags">
            <div>电压端: ${p.voltages.join(' | ')}</div>
            <div>电流端: ${p.currents.join(' | ')}</div>
            <div>解析式: <strong>${p.summary}</strong></div>
          </div>
          <p class="preset-desc">${p.analysis}</p>
        </div>
        <button type="button" class="btn btn-primary btn-sm btn-block" data-load-preset="${p.id}">
          一键载入仿真工作台
        </button>
      </article>
    `
    )
    .join('');

  container.querySelectorAll('[data-load-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = FAULT_PRESETS.find((p) => p.id === btn.dataset.loadPreset);
      if (preset) {
        document.getElementById('quickPresetSelect').value = preset.id;
        loadWiringToWorkbench(preset, true);
      }
    });
  });
}

/**
 * 执行反向查错检索并渲染结果表格
 */
function executeReverseDiagnosis() {
  const seq = document.getElementById('revSeqSelect').value;
  const phiDeg = Number(document.getElementById('revPhiInput').value || 30);
  const toleranceDeg = Number(document.getElementById('revTolInput').value || 8);
  const lockNormalVoltage = document.getElementById('revLockNormalU').checked;
  const standardOnly = document.getElementById('revStandardOnly').checked;
  const neutralOpen = document.getElementById('revNeutralOpen').checked;

  const measuredLagAngles = [1, 2, 3].map((idx) => {
    const isOpen = document.getElementById(`revOpen${idx}`).checked;
    if (isOpen) return 'OPEN';
    return Number(document.getElementById(`revAng${idx}`).value || 0);
  });

  const powerSigns = [1, 2, 3].map((idx) => document.getElementById(`revSign${idx}`).value);

  const results = diagnoseWiring({
    mode: state.reverseMode,
    phaseSequence: seq,
    phiDeg,
    toleranceDeg,
    neutralOpen,
    standardOnly,
    lockNormalVoltage,
    measuredLagAngles,
    powerSigns
  });

  state.lastReverseCandidates = results;
  document.getElementById('revMatchCountBadge').textContent = `匹配 ${results.length} 组方案`;

  const tbody = document.getElementById('reverseResultBody');
  if (results.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="7" style="text-align:center; padding: 20px; color:#64748b;">
          未找到符合当前约束的接线组合。建议适当放宽角度容差 ±Δθ，或取消勾选“已知表计端电压为正常接线”。
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = results
    .map((item, idx) => {
      const kStr = item.correctionFactorK === null ? '∞ (停走)' : item.correctionFactorK.toFixed(4);
      const errStr = state.reverseMode === 'angles' ? `${item.maxAngleError.toFixed(1)}°` : '--';
      return `
        <tr>
          <td>${item.phaseSequence}</td>
          <td>${item.voltages.join(', ')}</td>
          <td>${item.currents.join(', ')}</td>
          <td>${errStr}</td>
          <td><code>${item.symbolicFormula}</code></td>
          <td><strong>${kStr}</strong></td>
          <td>
            <button type="button" class="btn btn-xs btn-primary" data-apply-rev="${idx}">
              载入验证
            </button>
          </td>
        </tr>
      `;
    })
    .join('');

  tbody.querySelectorAll('[data-apply-rev]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const picked = state.lastReverseCandidates[Number(btn.dataset.applyRev)];
      if (picked) {
        loadWiringToWorkbench(
          {
            phaseSequence: picked.phaseSequence,
            phiDeg,
            neutralOpen,
            voltages: picked.voltages,
            currents: picked.currents
          },
          true
        );
      }
    });
  });
}

/**
 * 实战盲测考核模块初始化与抽题判卷逻辑
 */
function startNewQuiz() {
  const q = generateQuizQuestion();
  state.quizQuestion = q;

  const seqText = q.phaseSequence === 'ABC' ? '正相序 ABC' : '逆相序 ACB';
  const pfType = q.phiDeg > 0 ? `感性 φ=+${q.phiDeg}°` : q.phiDeg < 0 ? `容性 φ=${q.phiDeg}°` : '纯阻性 φ=0°';
  const neutralText = q.neutralOpen ? ' · 表计零线已断线' : ' · 零线完好';
  document.getElementById('quizConditionBadge').textContent = `${seqText} | ${pfType}${neutralText}`;

  renderPhasorSvg(document.getElementById('quizPhasorSvg'), q.analysis, { blindMode: true });

  const tbody = document.getElementById('quizMeterTableBody');
  tbody.innerHTML = q.analysis.elements
    .map((el) => {
      const lag = el.active ? `${el.lagAngle360.toFixed(1)}°` : '无信号';
      return `
        <tr>
          <td><strong>第 ${el.index} 元件</strong></td>
          <td>${el.uVolt.toFixed(1)}</td>
          <td>${el.iAmp.toFixed(2)}</td>
          <td>${lag}</td>
          <td>${el.powerW.toFixed(2)}</td>
        </tr>
      `;
    })
    .join('');

  // 重置答题卡默认选项
  document.getElementById('quizU1').value = 'Ua';
  document.getElementById('quizU2').value = 'Ub';
  document.getElementById('quizU3').value = 'Uc';
  document.getElementById('quizI1').value = '+Ia';
  document.getElementById('quizI2').value = '+Ib';
  document.getElementById('quizI3').value = '+Ic';
  document.getElementById('quizKInput').value = '';

  const fb = document.getElementById('quizFeedbackBox');
  fb.className = 'quiz-feedback hidden mt-16';
  fb.innerHTML = '';

  document.getElementById('btnSubmitQuiz').disabled = false;
  document.getElementById('btnLoadQuizToWorkbench').disabled = true;
}

function submitQuizAnswer() {
  if (!state.quizQuestion) return;

  const voltages = [
    document.getElementById('quizU1').value,
    document.getElementById('quizU2').value,
    document.getElementById('quizU3').value
  ];
  const currents = [
    document.getElementById('quizI1').value,
    document.getElementById('quizI2').value,
    document.getElementById('quizI3').value
  ];
  const kGuess = document.getElementById('quizKInput').value.trim();

  const grade = gradeQuizSubmission(state.quizQuestion, { voltages, currents, kGuess });

  state.quizStats.total += 1;
  if (grade.passed) {
    state.quizStats.passed += 1;
    state.quizStats.streak += 1;
  } else {
    state.quizStats.streak = 0;
  }

  document.getElementById('quizTotalCount').textContent = String(state.quizStats.total);
  document.getElementById('quizPassCount').textContent = String(state.quizStats.passed);
  document.getElementById('quizStreakCount').textContent = String(state.quizStats.streak);

  // 判卷后揭晓带完整相别标签的六角图
  renderPhasorSvg(document.getElementById('quizPhasorSvg'), state.quizQuestion.analysis, {
    blindMode: false
  });

  const kStandardText =
    grade.expectedK === null ? '∞（表计停走，填 0 或留空）' : grade.expectedK.toFixed(4);
  const fb = document.getElementById('quizFeedbackBox');
  fb.className = `quiz-feedback mt-16 ${grade.passed ? 'pass' : 'fail'}`;
  fb.innerHTML = `
    <div><strong>${grade.passed ? '判卷通过：诊断完全准确！' : '判卷未通过：存在诊断偏差'}</strong></div>
    <div class="mt-6">标准电压接入：<code>${grade.expectedVoltages.join(' / ')}</code>（${grade.uChecks.every(Boolean) ? '正确' : '有误'}）</div>
    <div>标准电流接入：<code>${grade.expectedCurrents.join(' / ')}</code>（${grade.iChecks.every(Boolean) ? '正确' : '有误'}）</div>
    <div>功率解析式：<code>${grade.symbolicFormula}</code></div>
    <div>标准更正系数 K：<strong>${kStandardText}</strong>（${grade.kCorrect ? '计算正确' : '计算有误'}）</div>
  `;

  document.getElementById('btnSubmitQuiz').disabled = true;
  document.getElementById('btnLoadQuizToWorkbench').disabled = false;
}

/**
 * 绑定全局 DOM 事件监听器
 */
function bindEvents() {
  // 顶部主导航切换
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => activateTab(btn.dataset.tab));
  });

  // 复位标准接线按钮
  document.getElementById('btnResetNormal').addEventListener('click', () => {
    document.getElementById('quickPresetSelect').value = 'normal-abc';
    loadWiringToWorkbench(FAULT_PRESETS[0], false);
  });

  // 相序切换
  document.querySelectorAll('[data-seq]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.phaseSequence = btn.dataset.seq;
      updateWorkbenchUI();
    });
  });

  // 功率因数角滑块、输入框与快捷芯片
  const onPhiChange = (val) => {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) {
      state.phiDeg = Math.max(-90, Math.min(90, parsed));
      updateWorkbenchUI();
    }
  };
  document.getElementById('phiSlider').addEventListener('input', (e) => onPhiChange(e.target.value));
  document.getElementById('phiInput').addEventListener('input', (e) => onPhiChange(e.target.value));
  document.querySelectorAll('[data-phi]').forEach((btn) => {
    btn.addEventListener('click', () => onPhiChange(btn.dataset.phi));
  });

  // 额定电压电流与零线断线开关
  document.getElementById('nominalUInput').addEventListener('input', (e) => {
    state.nominalU = Math.max(0, Number(e.target.value || 0));
    updateWorkbenchUI();
  });
  document.getElementById('nominalIInput').addEventListener('input', (e) => {
    state.nominalI = Math.max(0, Number(e.target.value || 0));
    updateWorkbenchUI();
  });
  document.getElementById('neutralOpenToggle').addEventListener('change', (e) => {
    state.neutralOpen = e.target.checked;
    updateWorkbenchUI();
  });

  // 电压与电流端子下拉选择
  ['u1Select', 'u2Select', 'u3Select'].forEach((id, idx) => {
    document.getElementById(id).addEventListener('change', (e) => {
      state.voltages[idx] = e.target.value;
      document.getElementById('quickPresetSelect').value = '';
      updateWorkbenchUI();
    });
  });
  ['i1Select', 'i2Select', 'i3Select'].forEach((id, idx) => {
    document.getElementById(id).addEventListener('change', (e) => {
      state.currents[idx] = e.target.value;
      document.getElementById('quickPresetSelect').value = '';
      updateWorkbenchUI();
    });
  });

  // 电流极性快速翻转按钮
  document.querySelectorAll('[data-flip]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.flip);
      const cur = state.currents[idx];
      if (cur === 'Open') return;
      state.currents[idx] = cur.startsWith('+') ? `-${cur.slice(1)}` : `+${cur.slice(1)}`;
      document.getElementById('quickPresetSelect').value = '';
      updateWorkbenchUI();
    });
  });

  // 追补电量计算器输入
  document.getElementById('meteredKwhInput').addEventListener('input', (e) => {
    state.meteredKwh = Number(e.target.value || 0);
    updateRecoveryUI();
  });
  document.getElementById('tariffInput').addEventListener('input', (e) => {
    state.tariff = Number(e.target.value || 0);
    updateRecoveryUI();
  });
  document.getElementById('btnNegateKwh').addEventListener('click', () => {
    state.meteredKwh = -state.meteredKwh;
    document.getElementById('meteredKwhInput').value = String(state.meteredKwh);
    updateRecoveryUI();
  });

  // 反向查错视图事件
  document.querySelectorAll('[data-revmode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.reverseMode = btn.dataset.revmode;
      document.querySelectorAll('[data-revmode]').forEach((b) => {
        b.classList.toggle('active', b.dataset.revmode === state.reverseMode);
      });
      document
        .getElementById('revAnglesBlock')
        .classList.toggle('hidden', state.reverseMode !== 'angles');
      document
        .getElementById('revSignsBlock')
        .classList.toggle('hidden', state.reverseMode !== 'signs');
    });
  });

  [1, 2, 3].forEach((idx) => {
    document.getElementById(`revOpen${idx}`).addEventListener('change', (e) => {
      document.getElementById(`revAng${idx}`).disabled = e.target.checked;
    });
  });

  document.getElementById('btnImportCurrentToReverse').addEventListener('click', () => {
    if (!state.currentAnalysis) return;
    document.getElementById('revSeqSelect').value = state.phaseSequence;
    document.getElementById('revPhiInput').value = String(state.phiDeg);
    document.getElementById('revNeutralOpen').checked = state.neutralOpen;
    const isNormU =
      state.voltages[0] === 'Ua' && state.voltages[1] === 'Ub' && state.voltages[2] === 'Uc';
    document.getElementById('revLockNormalU').checked = isNormU;

    state.currentAnalysis.elements.forEach((el, idx) => {
      const n = idx + 1;
      const openChk = document.getElementById(`revOpen${n}`);
      const angInp = document.getElementById(`revAng${n}`);
      openChk.checked = !el.active;
      angInp.disabled = !el.active;
      if (el.active) {
        angInp.value = el.lagAngle360.toFixed(1);
      }
      const p = el.powerW;
      document.getElementById(`revSign${n}`).value = p > 1e-3 ? '+' : p < -1e-3 ? '-' : '0';
    });
    executeReverseDiagnosis();
  });

  document.getElementById('btnRunDiagnosis').addEventListener('click', executeReverseDiagnosis);

  // 实战盲测考核事件
  document.getElementById('btnNewQuiz').addEventListener('click', startNewQuiz);
  document.getElementById('btnSubmitQuiz').addEventListener('click', submitQuizAnswer);
  document.getElementById('btnLoadQuizToWorkbench').addEventListener('click', () => {
    if (!state.quizQuestion) return;
    loadWiringToWorkbench(
      {
        phaseSequence: state.quizQuestion.phaseSequence,
        phiDeg: state.quizQuestion.phiDeg,
        neutralOpen: state.quizQuestion.neutralOpen,
        voltages: state.quizQuestion.secretVoltages,
        currents: state.quizQuestion.secretCurrents
      },
      true
    );
  });
}

// 启动初始化
document.addEventListener('DOMContentLoaded', () => {
  initPresetsLibrary();
  bindEvents();
  updateWorkbenchUI();
  executeReverseDiagnosis();
  startNewQuiz();
});
