/**
 * 三相四线三元件有功电能计量错接线解析核心引擎
 * 零外部依赖，同时兼容浏览器原生 ES Module 与 Node.js 单元测试环境
 *
 * 电气相位规约：
 * - 以 Ua 为 0° 参考基准（六角图正上方 12 点钟方向）
 * - 相量逆时针旋转：角度 > 0° 表示超前（逆时针），角度 < 0° 表示滞后（顺时针）
 * - 正相序 (ABC)：Ua = 0°, Ub = -120°, Uc = +120°
 * - 逆相序 (ACB)：Ua = 0°, Uc = -120°, Ub = +120°
 * - 负载角 φ ∈ [-90°, 90°]：φ > 0° 为感性滞后，φ < 0° 为容性超前，φ = 0° 为纯阻性
 */

export const VOLTAGE_OPTIONS = ['Ua', 'Ub', 'Uc', 'Open'];
export const CURRENT_OPTIONS = ['+Ia', '-Ia', '+Ib', '-Ib', '+Ic', '-Ic', 'Open'];

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const SQRT3 = Math.sqrt(3);
const EPSILON = 1e-7;

/**
 * 将角度归一化至 (-180°, 180°]
 * @param {number} deg 输入角度
 * @returns {number}
 */
export function normalizeAngle180(deg) {
  let a = ((deg % 360) + 360) % 360;
  if (a > 180) a -= 360;
  if (Math.abs(a + 180) < 1e-9) return 180;
  return Math.abs(a) < 1e-9 ? 0 : a;
}

/**
 * 将角度归一化至 [0°, 360°)
 * @param {number} deg 输入角度
 * @returns {number}
 */
export function normalizeAngle360(deg) {
  const a = ((deg % 360) + 360) % 360;
  return Math.abs(a - 360) < 1e-9 || Math.abs(a) < 1e-9 ? 0 : a;
}

/**
 * 计算两个角度之间的最短有向圆周角差 (a - b) ∈ (-180°, 180°]
 * @param {number} a 角度 A (°)
 * @param {number} b 角度 B (°)
 * @returns {number}
 */
export function circularAngleDiff(a, b) {
  return normalizeAngle180(a - b);
}

/**
 * 识别常见电力计量有理分式与 √3 根式系数，生成教科书级代数符号表示
 * @param {number} val 浮点系数
 * @returns {string}
 */
export function formatSymbolicCoeff(val) {
  if (Math.abs(val) < 1e-6) return '0';

  const sign = val < 0 ? '-' : '';
  const abs = Math.abs(val);

  // 常见有理数候选表 (分母 1, 2, 3, 4, 6)
  const rationals = [
    [1, 1], [2, 1], [3, 1],
    [1, 2], [3, 2], [5, 2],
    [1, 3], [2, 3], [4, 3], [5, 3],
    [1, 4], [3, 4], [5, 4], [7, 4],
    [1, 6], [5, 6]
  ];
  for (const [num, den] of rationals) {
    if (Math.abs(abs - num / den) < 1e-5) {
      return den === 1 ? `${sign}${num}` : `${sign}${num}/${den}`;
    }
  }

  // 常见 √3 倍数候选表: (num / den) * √3
  const surds = [
    [1, 1], [2, 1], [3, 1],
    [1, 2], [3, 2],
    [1, 3], [2, 3], [4, 3],
    [1, 4], [3, 4],
    [1, 6]
  ];
  for (const [num, den] of surds) {
    if (Math.abs(abs - (num * SQRT3) / den) < 1e-5) {
      const prefix = num === 1 ? '√3' : `${num}√3`;
      return den === 1 ? `${sign}${prefix}` : `${sign}${prefix}/${den}`;
    }
  }

  return `${sign}${abs.toFixed(4)}`;
}

/**
 * 构造形如 UI · (A·cosφ + B·sinφ) 的标准代数功率表达式
 * @param {number} coeffA cosφ 项系数
 * @param {number} coeffB sinφ 项系数
 * @returns {string}
 */
export function buildSymbolicPowerFormula(coeffA, coeffB) {
  const hasA = Math.abs(coeffA) >= 1e-6;
  const hasB = Math.abs(coeffB) >= 1e-6;

  if (!hasA && !hasB) return '0 (三相合成有功恒为零)';

  const formatTerm = (c, fnName, isFirst) => {
    const sym = formatSymbolicCoeff(Math.abs(c));
    const isNeg = c < 0;
    const body = sym === '1' ? fnName : `${sym}·${fnName}`;
    if (isFirst) {
      return isNeg ? `-${body}` : body;
    }
    return isNeg ? ` - ${body}` : ` + ${body}`;
  };

  if (hasA && !hasB) {
    const symA = formatSymbolicCoeff(coeffA);
    if (symA === '1') return 'UI·cosφ';
    if (symA === '-1') return '-UI·cosφ';
    return `${symA}UI·cosφ`;
  }

  if (!hasA && hasB) {
    const symB = formatSymbolicCoeff(coeffB);
    if (symB === '1') return 'UI·sinφ';
    if (symB === '-1') return '-UI·sinφ';
    return `${symB}UI·sinφ`;
  }

  const partA = formatTerm(coeffA, 'cosφ', true);
  const partB = formatTerm(coeffB, 'sinφ', false);
  return `UI·(${partA}${partB})`;
}

/**
 * 获取电网三相基准电压角度映射
 * @param {'ABC'|'ACB'} phaseSequence 相序
 * @returns {{Ua: number, Ub: number, Uc: number}}
 */
export function getPhaseBaseAngles(phaseSequence) {
  if (phaseSequence === 'ACB') {
    return { Ua: 0, Ub: 120, Uc: -120 };
  }
  return { Ua: 0, Ub: -120, Uc: 120 };
}

/**
 * 解析电流端子字符串（如 '+Ia', '-Ib', 'Open'）
 * @param {string} iTerm 电流端子代号
 * @param {{Ua: number, Ub: number, Uc: number}} baseAngles 相电压基准角
 * @returns {{connected: boolean, phase: string|null, polarity: number, baseAngleDeg: number}}
 */
function parseCurrentTerminal(iTerm, baseAngles) {
  if (!iTerm || iTerm === 'Open') {
    return { connected: false, phase: null, polarity: 0, baseAngleDeg: 0 };
  }
  const polarity = iTerm.startsWith('-') ? -1 : 1;
  const phaseKey = iTerm.slice(1); // 'Ia' | 'Ib' | 'Ic'
  const uKey = `U${phaseKey.slice(1)}`; // 'Ua' | 'Ub' | 'Uc'
  const phaseAngle = baseAngles[uKey] ?? 0;
  const baseAngleDeg = polarity === 1 ? phaseAngle : normalizeAngle180(phaseAngle + 180);
  return {
    connected: true,
    phase: phaseKey,
    polarity,
    baseAngleDeg
  };
}

/**
 * 执行三相四线三元件错接线完整相量与功率解析计算
 * @param {Object} rawConfig 配置对象
 * @returns {Object} 完整解析结果
 */
export function analyzeWiring(rawConfig = {}) {
  const phaseSequence = rawConfig.phaseSequence === 'ACB' ? 'ACB' : 'ABC';
  const phiDeg = Math.max(-90, Math.min(90, Number(rawConfig.phiDeg ?? 30)));
  const nominalU = Math.max(0, Number(rawConfig.nominalU ?? 220));
  const nominalI = Math.max(0, Number(rawConfig.nominalI ?? 5));
  const voltages = Array.isArray(rawConfig.voltages) && rawConfig.voltages.length === 3
    ? [...rawConfig.voltages]
    : ['Ua', 'Ub', 'Uc'];
  const currents = Array.isArray(rawConfig.currents) && rawConfig.currents.length === 3
    ? [...rawConfig.currents]
    : ['+Ia', '+Ib', '+Ic'];
  const neutralOpen = Boolean(rawConfig.neutralOpen);

  const phiRad = phiDeg * DEG_TO_RAD;
  const cosPhi = Math.cos(phiRad);
  const sinPhi = Math.sin(phiRad);

  let loadNature = '纯阻性 (φ = 0°)';
  if (phiDeg > EPSILON) loadNature = `感性滞后 (φ = +${phiDeg}°)`;
  else if (phiDeg < -EPSILON) loadNature = `容性超前 (φ = ${phiDeg}°)`;

  const baseAngles = getPhaseBaseAngles(phaseSequence);

  // 电网三相基准相量字典（标幺值 1.0）
  const referencePhasors = {
    Ua: { label: 'Ua', puMag: 1, mag: nominalU, angleDeg: baseAngles.Ua },
    Ub: { label: 'Ub', puMag: 1, mag: nominalU, angleDeg: baseAngles.Ub },
    Uc: { label: 'Uc', puMag: 1, mag: nominalU, angleDeg: baseAngles.Uc },
    Ia: { label: 'Ia', puMag: 1, mag: nominalI, angleDeg: normalizeAngle180(baseAngles.Ua - phiDeg) },
    Ib: { label: 'Ib', puMag: 1, mag: nominalI, angleDeg: normalizeAngle180(baseAngles.Ub - phiDeg) },
    Ic: { label: 'Ic', puMag: 1, mag: nominalI, angleDeg: normalizeAngle180(baseAngles.Uc - phiDeg) }
  };

  // 计算各电压端子原始复相量 (re = cosα, im = sinα)
  const rawUComplex = voltages.map((uTerm) => {
    if (!uTerm || uTerm === 'Open' || !(uTerm in baseAngles)) {
      return { connected: false, re: 0, im: 0 };
    }
    const rad = baseAngles[uTerm] * DEG_TO_RAD;
    return { connected: true, re: Math.cos(rad), im: Math.sin(rad) };
  });

  // 表计零线断线弥尔曼定理星点漂移计算
  let neutralShift = {
    active: neutralOpen,
    re: 0,
    im: 0,
    puMag: 0,
    voltMag: 0,
    angleDeg: 0,
    singleWireOpenLoop: false,
    warning: '零线完好：表计电压星点 O\' 锁定于中性点 N (U_O\'N = 0.0 V)。'
  };

  if (neutralOpen) {
    const connectedList = rawUComplex.filter((v) => v.connected);
    if (connectedList.length === 0) {
      neutralShift.warning = '表计零线断线且三相电压全断：所有电压线圈均无电位输入。';
    } else if (connectedList.length === 1) {
      // 仅有一相电压接入且零线断线时，电压线圈回路完全开路，有效压降为 0
      neutralShift.singleWireOpenLoop = true;
      neutralShift.re = connectedList[0].re;
      neutralShift.im = connectedList[0].im;
      neutralShift.puMag = 1;
      neutralShift.voltMag = nominalU;
      neutralShift.angleDeg = Math.atan2(neutralShift.im, neutralShift.re) * RAD_TO_DEG;
      neutralShift.warning = '严重开路：表计零线断线且仅单相接入，无法构成电压回路，三元件有效电压全为 0 V！';
    } else {
      const sumRe = connectedList.reduce((acc, v) => acc + v.re, 0);
      const sumIm = connectedList.reduce((acc, v) => acc + v.im, 0);
      const shiftRe = sumRe / connectedList.length;
      const shiftIm = sumIm / connectedList.length;
      const shiftPu = Math.hypot(shiftRe, shiftIm);
      const shiftDeg = shiftPu > EPSILON ? normalizeAngle180(Math.atan2(shiftIm, shiftRe) * RAD_TO_DEG) : 0;

      neutralShift.re = shiftRe;
      neutralShift.im = shiftIm;
      neutralShift.puMag = shiftPu;
      neutralShift.voltMag = shiftPu * nominalU;
      neutralShift.angleDeg = shiftDeg;

      if (shiftPu < 1e-5) {
        neutralShift.warning = '表计零线虽断线，但当前三相接入对称平衡 (Ua+Ub+Uc=0)，星点漂移 U_O\'N = 0.0 V；一旦任一相断相将立即引发电压畸变。';
      } else {
        neutralShift.warning = `表计星点发生弥尔曼漂移：U_O'N = ${(shiftPu * nominalU).toFixed(1)} V (${shiftPu.toFixed(3)} p.u. ∠ ${shiftDeg.toFixed(1)}°)，各相线圈有效电压幅值与相位已重构！`;
      }
    }
  }

  // 逐元件相量与功率解析
  let coeffA = 0;
  let coeffB = 0;

  const elements = [0, 1, 2].map((idx) => {
    const uTerm = voltages[idx];
    const iTerm = currents[idx];
    const rawU = rawUComplex[idx];
    const parsedI = parseCurrentTerminal(iTerm, baseAngles);

    let uPuMag = 0;
    let uAngleDeg = 0;
    if (rawU.connected && !neutralShift.singleWireOpenLoop) {
      const effRe = neutralOpen ? rawU.re - neutralShift.re : rawU.re;
      const effIm = neutralOpen ? rawU.im - neutralShift.im : rawU.im;
      uPuMag = Math.hypot(effRe, effIm);
      uAngleDeg = uPuMag > EPSILON ? normalizeAngle180(Math.atan2(effIm, effRe) * RAD_TO_DEG) : 0;
    }

    const iPuMag = parsedI.connected ? 1 : 0;
    const iAngleDeg = parsedI.connected ? normalizeAngle180(parsedI.baseAngleDeg - phiDeg) : 0;

    const active = uPuMag > EPSILON && iPuMag > EPSILON;
    const deltaDeg = active ? normalizeAngle180(uAngleDeg - parsedI.baseAngleDeg) : 0;
    const deltaRad = deltaDeg * DEG_TO_RAD;

    // 现场校验仪规约：电流滞后电压角 Φi = (θ_Ui - θ_Ii) mod 360°
    const lagAngle360 = active ? normalizeAngle360(uAngleDeg - iAngleDeg) : null;
    const angleDiff180 = active ? normalizeAngle180(uAngleDeg - iAngleDeg) : null;
    const cosTheta = active ? Math.cos((uAngleDeg - iAngleDeg) * DEG_TO_RAD) : 0;

    // P_i = UI * mU * mI * [cos(δ_i)*cosφ - sin(δ_i)*sinφ]
    const elCoeffCos = active ? uPuMag * iPuMag * Math.cos(deltaRad) : 0;
    const elCoeffSin = active ? -uPuMag * iPuMag * Math.sin(deltaRad) : 0;

    coeffA += elCoeffCos;
    coeffB += elCoeffSin;

    const powerW = nominalU * nominalI * (elCoeffCos * cosPhi + elCoeffSin * sinPhi);
    const symbolicExpr = buildSymbolicPowerFormula(elCoeffCos, elCoeffSin);

    let status = '零功/断路';
    if (active) {
      if (powerW > 1e-4) status = '正向做功';
      else if (powerW < -1e-4) status = '反向做功';
      else status = '无功正交(0W)';
    }

    return {
      index: idx + 1,
      uTerm,
      iTerm,
      uPuMag,
      uVolt: uPuMag * nominalU,
      uAngleDeg,
      iPuMag,
      iAmp: iPuMag * nominalI,
      iBaseAngleDeg: parsedI.baseAngleDeg,
      iAngleDeg,
      active,
      deltaDeg,
      lagAngle360,
      angleDiff180,
      cosTheta,
      coeffCos: elCoeffCos,
      coeffSin: elCoeffSin,
      powerW,
      symbolicExpr,
      status
    };
  });

  const pErrW = nominalU * nominalI * (coeffA * cosPhi + coeffB * sinPhi);
  const pTrueW = 3 * nominalU * nominalI * cosPhi;

  const isPurelyReactiveZero = Math.abs(pTrueW) < 1e-5;
  const isStopped = Math.abs(pErrW) < 1e-4;
  const isReversed = pErrW < -1e-4;

  let correctionFactorK = null;
  let errorRatePct = null;

  if (!isStopped) {
    correctionFactorK = pTrueW / pErrW;
  }
  if (!isPurelyReactiveZero) {
    errorRatePct = ((pErrW - pTrueW) / pTrueW) * 100;
  }

  let meterState = '正向正常计量';
  if (isStopped) {
    meterState = '电能表停走 (P_err = 0)';
  } else if (isReversed) {
    meterState = '电能表反转 (P_err < 0)';
  } else if (correctionFactorK !== null && Math.abs(correctionFactorK - 1) > 1e-4) {
    meterState = correctionFactorK > 1 ? '正向少计 (走慢)' : '正向多计 (走快)';
  }

  const symbolicFormula = buildSymbolicPowerFormula(coeffA, coeffB);
  const signB = coeffB < 0 ? '-' : '+';
  const decimalFormula = `UI · (${coeffA.toFixed(4)}·cosφ ${signB} ${Math.abs(coeffB).toFixed(4)}·sinφ)`;

  return {
    config: {
      phaseSequence,
      phiDeg,
      nominalU,
      nominalI,
      voltages,
      currents,
      neutralOpen
    },
    trig: {
      phiDeg,
      phiRad,
      cosPhi,
      sinPhi,
      loadNature
    },
    referencePhasors,
    neutralShift,
    elements,
    totals: {
      coeffA,
      coeffB,
      symbolicFormula,
      decimalFormula,
      pErrW,
      pTrueW,
      meterState,
      correctionFactorK,
      errorRatePct,
      isStopped,
      isReversed,
      isPurelyReactiveZero
    }
  };
}

/**
 * 追补电量与差错电费计算
 * 公式：W_true = K * W_err，ΔW = W_true - W_err
 * @param {number|null} correctionFactorK 更正系数 K
 * @param {number} meteredKwh 故障期抄见有功电量 W_err (kWh)
 * @param {number} tariffPerKwh 电价 (元/kWh)
 * @returns {Object}
 */
export function calculateEnergyRecovery(correctionFactorK, meteredKwh, tariffPerKwh = 0) {
  const wErr = Number(meteredKwh);
  const price = Math.max(0, Number(tariffPerKwh || 0));

  if (correctionFactorK === null || !Number.isFinite(correctionFactorK)) {
    return {
      valid: false,
      reason: '当前错接线导致电能表停走 (P_err = 0，更正系数 K → ∞)，无法由抄见有功字码直接推算，需依据无功表读数、负荷曲线或历史同期电量核定追补。',
      meteredKwh: wErr,
      trueKwh: null,
      deltaKwh: null,
      deltaFee: null,
      warning: ''
    };
  }

  const trueKwh = correctionFactorK * wErr;
  const deltaKwh = trueKwh - wErr;
  const deltaFee = deltaKwh * price;

  let warning = '';
  if (correctionFactorK < 0 && wErr > 0) {
    warning = '提示：当前 K < 0（电能表反转），若故障期间字轮倒走或读取反向电量，请将抄见电量 W_err 输入为负值（点击右上“切换正负号”）。';
  } else if (Math.abs(deltaKwh) < 1e-6) {
    warning = '当前计量准确无差错，无需追补或退补电量。';
  }

  return {
    valid: true,
    reason: '',
    meteredKwh: wErr,
    trueKwh,
    deltaKwh,
    deltaFee,
    warning
  };
}

/**
 * 判断一组端子配置是否属于常规无重复并联错接线（各非断路端子不重复占用同一相）
 * @param {string[]} voltages
 * @param {string[]} currents
 * @returns {boolean}
 */
function isStandardDistinctWiring(voltages, currents) {
  const uConn = voltages.filter((u) => u !== 'Open');
  if (new Set(uConn).size !== uConn.length) return false;

  const iPhases = currents
    .filter((i) => i !== 'Open')
    .map((i) => i.slice(1)); // Ia, Ib, Ic
  if (new Set(iPhases).size !== iPhases.length) return false;

  return true;
}

/**
 * 六角图反向查错搜索引擎：根据现场实测滞后角或分相功率符号反推全部匹配的错接线组合
 * @param {Object} criteria 检索判据
 * @returns {Array<Object>} 排序后的匹配候选方案列表
 */
export function diagnoseWiring(criteria = {}) {
  const mode = criteria.mode === 'signs' ? 'signs' : 'angles';
  const seqFilter = criteria.phaseSequence || 'ABC'; // 'ABC' | 'ACB' | 'ANY'
  const phiDeg = Number(criteria.phiDeg ?? 30);
  const toleranceDeg = Math.max(0.5, Number(criteria.toleranceDeg ?? 8));
  const neutralOpen = Boolean(criteria.neutralOpen);
  const standardOnly = criteria.standardOnly !== false;
  const lockNormalVoltage = Boolean(criteria.lockNormalVoltage);
  const maxResults = Number(criteria.maxResults ?? 35);

  const measuredLagAngles = criteria.measuredLagAngles || [30, 30, 30];
  const powerSigns = criteria.powerSigns || ['+', '+', '+'];

  const sequences = seqFilter === 'ANY' ? ['ABC', 'ACB'] : [seqFilter];
  const vSpace = lockNormalVoltage
    ? [['Ua', 'Ub', 'Uc']]
    : VOLTAGE_OPTIONS.flatMap((u1) =>
        VOLTAGE_OPTIONS.flatMap((u2) =>
          VOLTAGE_OPTIONS.map((u3) => [u1, u2, u3])
        )
      );

  const candidates = [];

  for (const seq of sequences) {
    for (const vCombo of vSpace) {
      for (const i1 of CURRENT_OPTIONS) {
        for (const i2 of CURRENT_OPTIONS) {
          for (const i3 of CURRENT_OPTIONS) {
            const iCombo = [i1, i2, i3];
            if (standardOnly && !isStandardDistinctWiring(vCombo, iCombo)) {
              continue;
            }

            const res = analyzeWiring({
              phaseSequence: seq,
              phiDeg,
              voltages: vCombo,
              currents: iCombo,
              neutralOpen
            });

            if (mode === 'angles') {
              let matched = true;
              let maxErr = 0;
              let sumSqErr = 0;

              for (let k = 0; k < 3; k++) {
                const target = measuredLagAngles[k];
                const el = res.elements[k];

                if (target === 'OPEN' || target === null || target === undefined) {
                  if (el.active) {
                    matched = false;
                    break;
                  }
                } else {
                  if (!el.active) {
                    matched = false;
                    break;
                  }
                  const err = Math.abs(circularAngleDiff(el.lagAngle360, Number(target)));
                  if (err > toleranceDeg) {
                    matched = false;
                    break;
                  }
                  if (err > maxErr) maxErr = err;
                  sumSqErr += err * err;
                }
              }

              if (matched) {
                const openCount =
                  vCombo.filter((x) => x === 'Open').length +
                  iCombo.filter((x) => x === 'Open').length;
                candidates.push({
                  phaseSequence: seq,
                  voltages: vCombo,
                  currents: iCombo,
                  maxAngleError: maxErr,
                  rmsAngleError: Math.sqrt(sumSqErr / 3),
                  openCount,
                  symbolicFormula: res.totals.symbolicFormula,
                  correctionFactorK: res.totals.correctionFactorK,
                  pErrW: res.totals.pErrW
                });
              }
            } else {
              // 按分元件功率正负号 (+ / 0 / -) 匹配
              let matched = true;
              for (let k = 0; k < 3; k++) {
                const expectedSign = powerSigns[k];
                const p = res.elements[k].powerW;
                const actualSign = p > 1e-3 ? '+' : p < -1e-3 ? '-' : '0';
                if (expectedSign !== actualSign) {
                  matched = false;
                  break;
                }
              }
              if (matched) {
                const openCount =
                  vCombo.filter((x) => x === 'Open').length +
                  iCombo.filter((x) => x === 'Open').length;
                candidates.push({
                  phaseSequence: seq,
                  voltages: vCombo,
                  currents: iCombo,
                  maxAngleError: 0,
                  rmsAngleError: 0,
                  openCount,
                  symbolicFormula: res.totals.symbolicFormula,
                  correctionFactorK: res.totals.correctionFactorK,
                  pErrW: res.totals.pErrW
                });
              }
            }
          }
        }
      }
    }
  }

  candidates.sort((a, b) => {
    if (Math.abs(a.maxAngleError - b.maxAngleError) > 1e-4) {
      return a.maxAngleError - b.maxAngleError;
    }
    if (a.openCount !== b.openCount) {
      return a.openCount - b.openCount;
    }
    return a.rmsAngleError - b.rmsAngleError;
  });

  return candidates.slice(0, maxResults);
}

/**
 * 12 个典型现场三相四线错接线工程案例库
 */
export const FAULT_PRESETS = [
  {
    id: 'normal-abc',
    name: '1. 标准正常接线（正相序）',
    category: '标准基准',
    phaseSequence: 'ABC',
    phiDeg: 30,
    neutralOpen: false,
    voltages: ['Ua', 'Ub', 'Uc'],
    currents: ['+Ia', '+Ib', '+Ic'],
    summary: 'P = 3UI·cosφ，K = 1.0000',
    analysis: '三元件电压与电流同相、同极性对应接入，各相电流滞后对应相电压 φ 角，电能表准确计量全部三相有功功率。'
  },
  {
    id: 'ia-reverse',
    name: '2. 单相电流极性反接（A相TA二次反接）',
    category: '极性反接',
    phaseSequence: 'ABC',
    phiDeg: 30,
    neutralOpen: false,
    voltages: ['Ua', 'Ub', 'Uc'],
    currents: ['-Ia', '+Ib', '+Ic'],
    summary: 'P = UI·cosφ，K = 3.0000（少计 2/3）',
    analysis: 'A相电流互感器 K1/K2 极性接反，第1元件产生反向功率 -UI·cosφ，与第2元件正功抵消，仅剩1相有效功率，表计走慢至正常的 1/3。'
  },
  {
    id: 'ia-ib-reverse',
    name: '3. 两相电流极性反接（A、B两相反接）',
    category: '极性反接',
    phaseSequence: 'ABC',
    phiDeg: 30,
    neutralOpen: false,
    voltages: ['Ua', 'Ub', 'Uc'],
    currents: ['-Ia', '-Ib', '+Ic'],
    summary: 'P = -UI·cosφ，K = -3.0000（表计反转）',
    analysis: 'A、B两相元件均输出 -UI·cosφ，合成总功率为 -UI·cosφ，电能表以正常转速的 1/3 反向倒走，现场极易引发大额电量差错。'
  },
  {
    id: 'all-i-reverse',
    name: '4. 三相电流极性全部反接',
    category: '极性反接',
    phaseSequence: 'ABC',
    phiDeg: 30,
    neutralOpen: false,
    voltages: ['Ua', 'Ub', 'Uc'],
    currents: ['-Ia', '-Ib', '-Ic'],
    summary: 'P = -3UI·cosφ，K = -1.0000（等速反转）',
    analysis: '三台 TA 一次穿心方向集体装反或二次极性全反，六角图三相电流均偏移 180°，表计等速倒走，更正系数 K = -1。'
  },
  {
    id: 'ua-open',
    name: '5. A相电压断相（零线完好）',
    category: '断相断流',
    phaseSequence: 'ABC',
    phiDeg: 30,
    neutralOpen: false,
    voltages: ['Open', 'Ub', 'Uc'],
    currents: ['+Ia', '+Ib', '+Ic'],
    summary: 'P = 2UI·cosφ，K = 1.5000（少计 1/3）',
    analysis: '电压熔丝熔断或端子松脱导致第1元件失压，因零线完好，B、C元件仍承受额定相电压，总计量功率为正常的 2/3，更正系数恒为 1.5。'
  },
  {
    id: 'ua-open-neutral-open',
    name: '6. A相电压断相伴表计零线断线',
    category: '复合故障',
    phaseSequence: 'ABC',
    phiDeg: 30,
    neutralOpen: true,
    voltages: ['Open', 'Ub', 'Uc'],
    currents: ['+Ia', '+Ib', '+Ic'],
    summary: 'P = 3/2·UI·cosφ，K = 2.0000（少计 1/2）',
    analysis: '经典国网技能竞赛考题：A相断相且表计零线断开后，B、C两电压线圈串联承受线电压 Ubc，每元件有效电压变为 (√3/2)U 且相位偏移 30°，合成有功降为 1.5UI·cosφ，更正系数 K = 2.0！'
  },
  {
    id: 'ia-open',
    name: '7. B相电流断流（试验接线盒电流片未打开）',
    category: '断相断流',
    phaseSequence: 'ABC',
    phiDeg: 30,
    neutralOpen: false,
    voltages: ['Ua', 'Ub', 'Uc'],
    currents: ['+Ia', 'Open', '+Ic'],
    summary: 'P = 2UI·cosφ，K = 1.5000（少计 1/3）',
    analysis: '现场校验后忘记打开联合接线盒 B 相电流短接连片，导致 I2 被旁路分流为零，第2元件不做功，应追补 0.5 倍抄见电量。'
  },
  {
    id: 'ia-ib-swap',
    name: '8. A、B两相电流互换（跨相接入）',
    category: '跨相互换',
    phaseSequence: 'ABC',
    phiDeg: 30,
    neutralOpen: false,
    voltages: ['Ua', 'Ub', 'Uc'],
    currents: ['+Ib', '+Ia', '+Ic'],
    summary: 'P = 0，电能表完全停走',
    analysis: '第1元件 P1 = UI·cos(120°+φ)，第2元件 P2 = UI·cos(-120°+φ)，两项相加为 -UI·cosφ，恰好与第3元件 +UI·cosφ 完全抵消，不论功率因数如何，总有功恒为 0！'
  },
  {
    id: 'voltage-cw-shift',
    name: '9. 电压顺相序循环错位（Ub, Uc, Ua）',
    category: '跨相互换',
    phaseSequence: 'ABC',
    phiDeg: 30,
    neutralOpen: false,
    voltages: ['Ub', 'Uc', 'Ua'],
    currents: ['+Ia', '+Ib', '+Ic'],
    summary: 'P = UI·(-3/2·cosφ + 3√3/2·sinφ)',
    analysis: '三相电压端子整体顺移一相，各元件电压均滞后对应相电流基准 120°，计量功率随负载功率因数角 φ 剧烈变化，当 φ = 30° 时 P = 0（停走），φ > 30° 时正转，φ < 30° 时反转。'
  },
  {
    id: 'acb-seq-mismatch',
    name: '10. 逆相序接入且B、C电流未随调',
    category: '跨相互换',
    phaseSequence: 'ACB',
    phiDeg: 30,
    neutralOpen: false,
    voltages: ['Ua', 'Uc', 'Ub'],
    currents: ['+Ia', '+Ib', '+Ic'],
    summary: '逆相序跨相，P = 0（电能表停走）',
    analysis: '电网为逆相序 ACB，现场人员将表计电压按正序相位硬调为 Ua, Uc, Ub 却未同步调整 B、C 电流回路，导致 2、3 元件跨相抵消第 1 元件功率。'
  },
  {
    id: 'shift-and-two-rev',
    name: '11. 电压循环错位且A、C电流反接',
    category: '复合故障',
    phaseSequence: 'ABC',
    phiDeg: 30,
    neutralOpen: false,
    voltages: ['Ub', 'Uc', 'Ua'],
    currents: ['-Ia', '+Ib', '-Ic'],
    summary: 'P = UI·(1/2·cosφ - √3/2·sinφ)',
    analysis: '高隐蔽性复合错接线：φ = 30° 时恰巧 P_err = 0，若负荷偏感性 (φ > 30°) 表计微弱反转，仅凭表计转向极易误判，必须结合六角图相位角诊断。'
  },
  {
    id: 'ub-uc-swap-ib-rev',
    name: '12. B、C电压互换且B相电流极性反接',
    category: '复合故障',
    phaseSequence: 'ABC',
    phiDeg: 30,
    neutralOpen: false,
    voltages: ['Ua', 'Uc', 'Ub'],
    currents: ['+Ia', '-Ib', '+Ic'],
    summary: 'P = UI·(cosφ + √3·sinφ)',
    analysis: '第1元件正常，第2元件接入 Uc 与 -Ib（夹角 60°-φ），第3元件接入 Ub 与 +Ic（夹角 120°+φ），在 φ=30° 时 P_err = √3·UI，仍正向旋转但存在显著计量偏差。'
  }
];

/**
 * 随机生成一道实战盲测错接线考题
 * @param {Function} rng 随机数生成函数 [0, 1)
 * @returns {Object} 盲测考题对象
 */
export function generateQuizQuestion(rng = Math.random) {
  const phiPool = [15, 20, 25, 30, 35, 40, 45, -25, -30];
  const phiDeg = phiPool[Math.floor(rng() * phiPool.length)];
  const phaseSequence = rng() < 0.75 ? 'ABC' : 'ACB';

  // 从非标准正常案例或程序化组合中抽取有代表性的错接线
  const nonTrivialPresets = FAULT_PRESETS.slice(1);
  let voltages;
  let currents;
  let neutralOpen = false;

  if (rng() < 0.65) {
    const picked = nonTrivialPresets[Math.floor(rng() * nonTrivialPresets.length)];
    voltages = [...picked.voltages];
    currents = [...picked.currents];
    neutralOpen = picked.neutralOpen;
  } else {
    // 随机生成互不重复的跨相 + 反接组合
    const permU = ['Ua', 'Ub', 'Uc'];
    for (let i = permU.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [permU[i], permU[j]] = [permU[j], permU[i]];
    }
    const permI = ['Ia', 'Ib', 'Ic'];
    for (let i = permI.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [permI[i], permI[j]] = [permI[j], permI[i]];
    }
    voltages = permU;
    currents = permI.map((p) => (rng() < 0.4 ? `-${p}` : `+${p}`));
  }

  const analysis = analyzeWiring({
    phaseSequence,
    phiDeg,
    voltages,
    currents,
    neutralOpen
  });

  return {
    id: `Q-${Date.now()}-${Math.floor(rng() * 1000)}`,
    phaseSequence,
    phiDeg,
    neutralOpen,
    secretVoltages: voltages,
    secretCurrents: currents,
    analysis
  };
}

/**
 * 对考生提交的盲测诊断结果进行精确判卷
 * @param {Object} question 盲测考题
 * @param {{voltages: string[], currents: string[], kGuess: string|number|null}} submission 考生提交答案
 * @returns {Object} 判卷结果详情
 */
export function gradeQuizSubmission(question, submission) {
  const uChecks = [0, 1, 2].map((i) => submission.voltages[i] === question.secretVoltages[i]);
  const iChecks = [0, 1, 2].map((i) => submission.currents[i] === question.secretCurrents[i]);
  const wiringAllCorrect = uChecks.every(Boolean) && iChecks.every(Boolean);

  const expectedK = question.analysis.totals.correctionFactorK;
  let kCorrect = false;
  const rawK = submission.kGuess;

  if (expectedK === null) {
    // 表计停走时，留空或填 0 均视为正确识别停走奇点
    kCorrect = rawK === '' || rawK === null || rawK === undefined || Number(rawK) === 0;
  } else if (rawK !== '' && rawK !== null && rawK !== undefined && Number.isFinite(Number(rawK))) {
    kCorrect = Math.abs(Number(rawK) - expectedK) <= 0.05;
  }

  const passed = wiringAllCorrect && kCorrect;

  return {
    passed,
    wiringAllCorrect,
    kCorrect,
    uChecks,
    iChecks,
    expectedVoltages: question.secretVoltages,
    expectedCurrents: question.secretCurrents,
    expectedK,
    symbolicFormula: question.analysis.totals.symbolicFormula
  };
}
