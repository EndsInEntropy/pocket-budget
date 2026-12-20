// Small hand-rolled chart helpers. Each returns an HTML/SVG string.
// Marks follow one spec: bars <= 24px, 4px rounded data-end, 2px gaps, 2px lines, recessive grid.

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const fmtGBP0 = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP', maximumFractionDigits: 0 });
const fmtGBP = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' });
export const money = v => fmtGBP.format(v || 0);
export const money0 = v => fmtGBP0.format(Math.round(v || 0));
export const compact = v => Math.abs(v) >= 10000 ? `£${Math.round(v / 1000)}K` : fmtGBP0.format(v);

/** Tall segmented bar: one whole split into parts. Parts at zero draw nothing. */
export function segBar(parts, ariaLabel) {
  const total = parts.reduce((s, p) => s + Math.max(0, p.value), 0) || 1;
  const blocks = parts.filter(p => p.value > 0).map(p => {
    const pct = p.value / total * 100;
    const tip = `<b>${esc(p.label)}</b><br>${money(p.value)} · ${pct.toFixed(0)}%`;
    return `<div class="${p.cls || ''}" style="flex:${p.value} 1 0;background:${p.color}" data-tip="${esc(tip)}" tabindex="0" aria-label="${esc(p.label)} ${money(p.value)}, ${pct.toFixed(0)} percent">${pct >= 11 ? pct.toFixed(0) + '%' : ''}</div>`;
  }).join('');
  const legend = parts.map(p => `<span><i class="key" style="background:${p.color}"></i>${esc(p.label)}</span>`).join('');
  return `<div class="segbar" role="img" aria-label="${esc(ariaLabel)}">${blocks}</div><div class="legend">${legend}</div>`;
}

/** Horizontal bars, single series. rows: [{label, value, sub?}] */
export function hbars(rows, color, { max } = {}) {
  const m = max ?? Math.max(1, ...rows.map(r => Math.abs(r.value)));
  return `<div class="hbars">${rows.map(r => {
    const w = Math.max(0, Math.abs(r.value) / m * 100);
    const tip = `<b>${esc(r.label)}</b><br>${money(r.value)}${r.sub ? '<br>' + esc(r.sub) : ''}`;
    return `<div class="hbar" data-tip="${esc(tip)}" tabindex="0">
      <span class="lbl">${esc(r.label)}${r.sub ? ` <span class="muted tiny">· ${esc(r.sub)}</span>` : ''}</span>
      <span class="val">${money0(r.value)}</span>
      <span class="track"><i style="width:${w}%;background:${r.color || color}"></i></span>
    </div>`;
  }).join('')}</div>`;
}

function niceMax(v) {
  if (v <= 0) return 100;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}
const topRounded = (x, y, w, h, r) => {
  r = Math.min(r, h, w / 2);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
};

/**
 * Stacked columns with an optional line series on the same axis.
 * series: [{name, color, values[]}], line: {name, color, values[]}
 */
export function stackedColumns({ labels, series, line, height = 220, selected = -1, onSelectAttr = 'data-col', notes = [] }) {
  const W = 340, H = height, padL = 40, padR = 6, padT = notes.length ? 28 : 12, padB = 24;
  const n = labels.length;
  const totals = labels.map((_, i) => series.reduce((s, se) => s + Math.max(0, se.values[i] || 0), 0));
  const ymax = niceMax(Math.max(...totals, ...(line ? line.values.map(v => v || 0) : [0])));
  const ih = H - padT - padB, iw = W - padL - padR;
  const y = v => padT + ih - v / ymax * ih;
  const band = iw / n, bw = Math.min(24, band * 0.62);
  let out = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Monthly breakdown chart">`;
  for (let t = 0; t <= 4; t++) {
    const v = ymax / 4 * t, yy = y(v);
    out += `<line class="${t ? 'grid' : 'base'}" x1="${padL}" x2="${W - padR}" y1="${yy}" y2="${yy}"/>`;
    out += `<text x="${padL - 6}" y="${yy + 3.5}" text-anchor="end">${compact(v)}</text>`;
  }
  labels.forEach((lab, i) => {
    const cx = padL + band * i + band / 2;
    if (i === selected) out += `<rect class="sel" x="${cx - band / 2}" y="${padT}" width="${band}" height="${ih}" rx="6"/>`;
    let acc = 0;
    const segs = series.map(se => ({ se, v: Math.max(0, se.values[i] || 0) })).filter(s => s.v > 0);
    segs.forEach((s, k) => {
      const y0 = y(acc), y1 = y(acc + s.v);
      const gap = k > 0 ? 2 : 0;
      const h = Math.max(0, y0 - y1 - gap);
      const top = k === segs.length - 1;
      out += top ? `<path d="${topRounded(cx - bw / 2, y1, bw, h, 4)}" fill="${s.se.color}"/>`
        : `<rect x="${cx - bw / 2}" y="${y1}" width="${bw}" height="${h}" fill="${s.se.color}"/>`;
      acc += s.v;
    });
    out += `<text x="${cx}" y="${H - 8}" text-anchor="middle">${lab}</text>`;
  });
  if (line) {
    const pts = line.values.map((v, i) => v == null ? null : [padL + band * i + band / 2, y(v)]);
    // Draw segment by segment so projected stretches can be dashed.
    for (let i = 1; i < pts.length; i++) {
      if (!pts[i] || !pts[i - 1]) continue;
      const dashed = line.dashed && (line.dashed[i] || line.dashed[i - 1]);
      out += `<line x1="${pts[i - 1][0]}" y1="${pts[i - 1][1]}" x2="${pts[i][0]}" y2="${pts[i][1]}" stroke="${line.color}" stroke-width="2" stroke-linecap="round" ${dashed ? 'stroke-dasharray="4 4"' : ''}/>`;
    }
    pts.forEach((p, i) => p && (out += line.dashed && line.dashed[i]
      ? `<circle cx="${p[0]}" cy="${p[1]}" r="4" fill="var(--surface)" stroke="${line.color}" stroke-width="2"/>`
      : `<circle cx="${p[0]}" cy="${p[1]}" r="4" fill="${line.color}" stroke="var(--surface)" stroke-width="2"/>`));
  }
  for (const n of notes) {
    const cx = padL + band * n.i + band / 2;
    const top = y(totals[n.i]);
    const ty = Math.max(10, Math.min(top - 6, (line && line.values[n.i] != null ? y(line.values[n.i]) - 8 : top - 6)));
    const anchor = n.i === 0 ? "start" : n.i === labels.length - 1 ? "end" : "middle";
    out += `<text class="label" x="${anchor === 'start' ? cx - bw / 2 : anchor === 'end' ? cx + bw / 2 : cx}" y="${ty}" text-anchor="${anchor}" style="font-weight:600">${esc(n.text)}</text>`;
  }
  labels.forEach((lab, i) => {
    const rows = series.map(se => `<span class="tk" style="background:${se.color}"></span>${esc(se.name)} ${money0(se.values[i] || 0)}`);
    if (line && line.values[i] != null) rows.unshift(`<span class="tk" style="background:${line.color};height:2px"></span>${esc(line.name)} ${money0(line.values[i])}${line.dashed && line.dashed[i] ? ' (projected)' : ''}`);
    const tip = `<b>${esc(lab)}</b><br>${rows.join('<br>')}`;
    out += `<rect class="hit" x="${padL + band * i}" y="${padT}" width="${band}" height="${ih + padB}" data-tip="${esc(tip)}" ${onSelectAttr}="${i}" tabindex="0"/>`;
  });
  return out + '</svg>';
}

/** Single-series line with area wash, e.g. a debt balance projection. */
export function lineArea({ labels, values, color, height = 160, tickEvery = 1, target = null, targetLabel = '' }) {
  const W = 340, H = height, padL = 40, padR = 8, padT = 10, padB = 22;
  const ymax = niceMax(Math.max(...values, target || 0));
  const ih = H - padT - padB, iw = W - padL - padR;
  const x = i => padL + (values.length < 2 ? iw / 2 : iw * i / (values.length - 1));
  const y = v => padT + ih - v / ymax * ih;
  let out = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Line chart">`;
  for (let t = 0; t <= 4; t++) {
    const v = ymax / 4 * t;
    out += `<line class="${t ? 'grid' : 'base'}" x1="${padL}" x2="${W - padR}" y1="${y(v)}" y2="${y(v)}"/><text x="${padL - 6}" y="${y(v) + 3.5}" text-anchor="end">${compact(v)}</text>`;
  }
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
  out += `<path d="${d}L${x(values.length - 1)},${y(0)}L${x(0)},${y(0)}Z" fill="${color}" opacity=".1"/>`;
  out += `<path d="${d}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
  labels.forEach((l, i) => { if (i % tickEvery === 0 || i === labels.length - 1) out += `<text x="${x(i)}" y="${H - 6}" text-anchor="middle">${esc(l)}</text>`; });
  if (target != null) out += `<line class="ref" x1="${padL}" x2="${W - padR}" y1="${y(target)}" y2="${y(target)}"/><text class="label" x="${W - padR}" y="${y(target) - 5}" text-anchor="end">${esc(targetLabel || 'Target ' + money0(target))}</text>`;
  const last = values.length - 1;
  out += `<circle cx="${x(last)}" cy="${y(values[last])}" r="4" fill="${color}" stroke="var(--surface)" stroke-width="2"/>`;
  const band = iw / Math.max(1, values.length);
  values.forEach((v, i) => out += `<rect class="hit" x="${x(i) - band / 2}" y="${padT}" width="${band}" height="${ih}" data-tip="${esc(`<b>${esc(labels[i])}</b><br>${money(v)}`)}"/>`);
  return out + '</svg>';
}

/**
 * Multi-line chart on one axis with a crosshair tooltip per month.
 * series: [{name, color, values[], dashed?: bool[]}]
 * marks: indexes of months to highlight (shaded band + marker); tips: extra tooltip HTML per month.
 */
export function multiLine({ labels, series, marks = [], tips = [], height = 230, selected = -1, onSelectAttr = 'data-col' }) {
  const W = 340, H = height, padL = 40, padR = 8, padT = 18, padB = 24;
  const n = labels.length;
  const ymax = niceMax(Math.max(...series.flatMap(s => s.values.map(v => v || 0))));
  const ih = H - padT - padB, iw = W - padL - padR;
  const band = iw / n;
  const x = i => padL + band * i + band / 2;
  const y = v => padT + ih - v / ymax * ih;
  let out = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Monthly line chart">`;
  for (const i of marks) {
    out += `<rect x="${x(i) - band / 2 + 1}" y="${padT}" width="${band - 2}" height="${ih}" rx="5" fill="var(--big)" opacity=".13"/>`;
    out += `<path d="M${x(i)},${padT - 12} l5,5 l-5,5 l-5,-5 z" fill="var(--big)"/>`;
  }
  if (selected >= 0) out += `<line x1="${x(selected)}" x2="${x(selected)}" y1="${padT}" y2="${padT + ih}" stroke="var(--ink-2)" stroke-width="1"/>`;
  for (let t = 0; t <= 4; t++) {
    const v = ymax / 4 * t, yy = y(v);
    out += `<line class="${t ? 'grid' : 'base'}" x1="${padL}" x2="${W - padR}" y1="${yy}" y2="${yy}"/><text x="${padL - 6}" y="${yy + 3.5}" text-anchor="end">${compact(v)}</text>`;
  }
  labels.forEach((l, i) => out += `<text x="${x(i)}" y="${H - 8}" text-anchor="middle">${esc(l)}</text>`);
  for (const s of series) {
    for (let i = 1; i < n; i++) {
      if (s.values[i] == null || s.values[i - 1] == null) continue;
      const dashed = s.dashed && (s.dashed[i] || s.dashed[i - 1]);
      out += `<line x1="${x(i - 1)}" y1="${y(s.values[i - 1])}" x2="${x(i)}" y2="${y(s.values[i])}" stroke="${s.color}" stroke-width="2" stroke-linecap="round" ${dashed ? 'stroke-dasharray="4 4"' : ''}/>`;
    }
    // Dots only on highlighted months and the selected month, so the lines stay clean.
    for (const i of new Set([...marks, selected].filter(i => i >= 0))) {
      if (s.values[i] == null) continue;
      out += `<circle cx="${x(i)}" cy="${y(s.values[i])}" r="4" fill="${s.color}" stroke="var(--surface)" stroke-width="2"/>`;
    }
  }
  labels.forEach((lab, i) => {
    const rows = series.map(s => `<span class="tk" style="background:${s.color}"></span>${esc(s.name)} ${money0(s.values[i] || 0)}${s.dashed && s.dashed[i] ? ' (projected)' : ''}`);
    const tip = `<b>${esc(lab)}</b><br>${rows.join('<br>')}${tips[i] ? '<br>' + tips[i] : ''}`;
    out += `<rect class="hit" x="${x(i) - band / 2}" y="0" width="${band}" height="${H}" data-tip="${esc(tip)}" ${onSelectAttr}="${i}" tabindex="0"/>`;
  });
  return out + '</svg>';
}

/**
 * Plan timeline: months across, one column per plan in its month, height = cost.
 * bars: [{i, amount, color, label?, tip, sel?, tail?: [{i, v}]}]  tail = remaining balance after the month (fades out).
 */
export function planTimeline({ labels, bars, height = 220, onSelectAttr = 'data-ahead', selected = -1 }) {
  const W = 340, H = height, padL = 40, padR = 8, padT = 22, padB = 24;
  const n = labels.length;
  const ymax = niceMax(Math.max(1, ...bars.flatMap(b => [b.amount, ...(b.tail || []).map(t => t.v)])));
  const ih = H - padT - padB, iw = W - padL - padR, band = iw / n;
  const x = i => padL + band * i + band / 2;
  const y = v => padT + ih - v / ymax * ih;
  let defs = '', out = '';
  if (selected >= 0) out += `<rect class="sel" x="${x(selected) - band / 2}" y="${padT}" width="${band}" height="${ih}" rx="6"/>`;
  for (let t = 0; t <= 4; t++) {
    const v = ymax / 4 * t, yy = y(v);
    out += `<line class="${t ? 'grid' : 'base'}" x1="${padL}" x2="${W - padR}" y1="${yy}" y2="${yy}"/><text x="${padL - 6}" y="${yy + 3.5}" text-anchor="end">${compact(v)}</text>`;
  }
  labels.forEach((l, i) => out += `<text x="${x(i)}" y="${H - 8}" text-anchor="middle">${esc(l)}</text>`);
  // Lay out bars that share a month side by side.
  const byMonth = {};
  bars.forEach(b => (byMonth[b.i] ??= []).push(b));
  const placed = [];
  for (const [i, list] of Object.entries(byMonth)) {
    const gap = 2, bw = Math.min(16, (band - 4 - gap * (list.length - 1)) / list.length);
    const total = bw * list.length + gap * (list.length - 1);
    list.forEach((b, k) => placed.push({ ...b, bx: x(+i) - total / 2 + k * (bw + gap), bw }));
  }
  // Ramps (pot filling up before the plan) and tails (card balance after) go under the bars.
  placed.forEach((b, idx) => {
    if (!b.ramp || !b.ramp.length) return;
    const gid = `ramp${idx}`;
    defs += `<linearGradient id="${gid}" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="${b.color}" stop-opacity=".04"/><stop offset="1" stop-color="${b.color}" stop-opacity=".45"/></linearGradient>`;
    const pts = [...b.ramp.map(t => [x(t.i), y(t.v)]), [b.bx, y(b.ramp.at(-1).v)]];
    const line = pts.map((pt, k) => (k ? 'L' : 'M') + pt[0].toFixed(1) + ',' + pt[1].toFixed(1)).join('');
    out += `<path d="${line}L${b.bx.toFixed(1)},${y(0)}L${pts[0][0].toFixed(1)},${y(0)}Z" fill="url(#${gid})"/>`;
    out += `<path d="${line}" fill="none" stroke="${b.color}" stroke-width="1.5" stroke-opacity=".5" stroke-linecap="round"/>`;
  });
  placed.forEach((b, idx) => {
    if (!b.tail || !b.tail.length) return;
    const gid = `tail${idx}`;
    defs += `<linearGradient id="${gid}" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="${b.color}" stop-opacity=".45"/><stop offset="1" stop-color="${b.color}" stop-opacity=".04"/></linearGradient>`;
    const pts = [[b.bx + b.bw, y(b.amount)], ...b.tail.map(t => [Math.min(W - padR, x(t.i)), y(t.v)])];
    const d = pts.map((p, k) => (k ? 'L' : 'M') + p[0].toFixed(1) + ',' + p[1].toFixed(1)).join('') + `L${pts.at(-1)[0].toFixed(1)},${y(0)}L${(b.bx + b.bw).toFixed(1)},${y(0)}Z`;
    out += `<path d="${d}" fill="url(#${gid})"/>`;
    out += `<path d="${pts.map((p, k) => (k ? 'L' : 'M') + p[0].toFixed(1) + ',' + p[1].toFixed(1)).join('')}" fill="none" stroke="${b.color}" stroke-width="1.5" stroke-opacity=".5" stroke-linecap="round"/>`;
  });
  placed.forEach(b => {
    const top = y(b.amount), h = Math.max(2, y(0) - top);
    const r = Math.min(4, b.bw / 2, h);
    out += `<path d="M${b.bx},${y(0)}V${top + r}Q${b.bx},${top} ${b.bx + r},${top}H${b.bx + b.bw - r}Q${b.bx + b.bw},${top} ${b.bx + b.bw},${top + r}V${y(0)}Z" fill="${b.color}"/>`;
  });
  // Selective labels: the biggest plans, and never two in neighbouring months.
  const used = []; const seen = new Set();
  placed.slice().sort((a, b) => b.amount - a.amount).forEach(b => {
    if (!b.label || used.length >= 4) return;
    const cx = b.bx + b.bw / 2;
    const anchor = b.i <= 0 ? 'start' : b.i >= n - 1 ? 'end' : 'middle';
    const w = b.label.length * 6.4 + 6;
    const x0 = anchor === 'start' ? b.bx : anchor === 'end' ? b.bx + b.bw - w : cx - w / 2;
    const ty = Math.max(12, y(b.amount) - 6);
    // Skip a label that would overlap one already placed (measured, not guessed by month).
    if (seen.has(b.i)) return; seen.add(b.i); // only the biggest plan in a month gets a label
    if (used.some(u => x0 < u.x1 && x0 + w > u.x0 && Math.abs(ty - u.y) < 22)) return;
    used.push({ x0, x1: x0 + w, y: ty });
    out += `<text class="label" x="${anchor === 'start' ? b.bx : anchor === 'end' ? b.bx + b.bw : cx}" y="${ty}" text-anchor="${anchor}" style="font-weight:600">${esc(b.label)}</text>`;
  });
  placed.forEach(b => {
    out += `<rect class="hit" x="${b.bx - 3}" y="${padT}" width="${b.bw + 6}" height="${ih}" data-tip="${esc(b.tip)}" ${onSelectAttr}="${b.i}" tabindex="0"/>`;
  });
  // Empty months still select on tap.
  labels.forEach((_, i) => { if (!byMonth[i]) out += `<rect class="hit" x="${x(i) - band / 2}" y="${padT}" width="${band}" height="${ih}" ${onSelectAttr}="${i}"/>`; });
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Timeline of planned costs">${defs ? `<defs>${defs}</defs>` : ''}${out}</svg>`;
}
