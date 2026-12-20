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
export function lineArea({ labels, values, color, height = 160, tickEvery = 1 }) {
  const W = 340, H = height, padL = 40, padR = 8, padT = 10, padB = 22;
  const ymax = niceMax(Math.max(...values));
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
