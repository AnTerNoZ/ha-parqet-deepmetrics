import { registerElement } from './diagnostics-frontend';

import { LitElement, html, css } from 'lit';
import { property, state } from 'lit/decorators.js';
import type { Hass, DiscoveredPortfolio } from './types';
import { narrowTableStyles } from './narrow-table';
import { fmtCurrency, fmtPct, resolveCurrencySymbol, valueClass } from './utils';
import { accountTotalEntryId, discoverPortfoliosForCard } from './discovery';
import { languageFromHass, localeForHass, t } from './localize';
import './components/loading-spinner';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const w = window as any;
w['customCards'] = w['customCards'] || [];
if (!w['customCards'].some((c: { type: string }) => c.type === 'parqet-deepmetrics-snapshot-card')) {
  w['customCards'].push({
    type: 'parqet-deepmetrics-snapshot-card',
    name: t('snapshot.name'),
    description: t('snapshot.description'),
    preview: false,
  });
}

type SnapshotSortCol = 'name' | 'value' | 'pl' | 'plPct' | 'weight';

interface SnapshotHolding {
  id: string;
  name: string;
  logo: string | null;
  shares: number;
  current_price: number;
  current_value: number;
  snapshot_price: number | null;
  snapshot_value: number | null;
  daily_pl: number | null;
  daily_pl_pct: number | null;
  weight: number;
}

interface SnapshotData {
  snapshot_date: string | null;
  snapshot_taken_at: string | null;
  holdings: SnapshotHolding[];
  total_value: number;
  total_snapshot_value: number | null;
  total_daily_pl: number | null;
  total_daily_pl_pct: number | null;
  currency?: string;
}

interface SnapshotCardConfig {
  type: string;
  device_id?: string;
  entity?: string;
  entry_id?: string;
  currency_symbol?: string;
  holdings_limit?: number;
  show_logo?: boolean;
  compact?: boolean;
}

export class ParqetSnapshotCard extends LitElement {
  @property({ attribute: false }) hass!: Hass;

  @state() private _config: SnapshotCardConfig = { type: 'custom:parqet-deepmetrics-snapshot-card' };
  @state() _portfolio: DiscoveredPortfolio | null = null;
  @state() _data: SnapshotData | null = null;
  @state() _loading = false;
  @state() _error = '';
  @state() _notEnabled = false;
  @state() _isAccountTotal = false;
  @state() private _taking = false;
  @state() private _notice = '';
  @state() private _sortBy: SnapshotSortCol = 'pl';
  @state() private _sortAsc = false;

  setConfig(config: SnapshotCardConfig) {
    this._config = config;
  }

  getCardSize(): number {
    return 4;
  }

  static getConfigForm() {
    const language = languageFromHass();
    return {
      schema: [
        { name: 'device_id', selector: { device: { integration: 'parqet_deepmetrics' } } },
        { name: 'currency_symbol', selector: { text: {} } },
        { name: 'holdings_limit', selector: { number: { min: 1, max: 200, mode: 'box' } } },
        { name: 'show_logo', selector: { boolean: {} } },
        { name: 'compact', selector: { boolean: {} } },
      ],
      computeLabel: (schema: { name: string }) => {
        const labels: Record<string, string> = {
          device_id: t('editor.device', language),
          currency_symbol: t('editor.currencySymbol', language),
          holdings_limit: t('editor.holdingsLimit', language),
          show_logo: t('editor.showLogo', language),
          compact: t('editor.compact', language),
        };
        return labels[schema.name] || schema.name;
      },
    };
  }

  connectedCallback() {
    super.connectedCallback();
    this._discoverPortfolio();
  }

  updated(changed: Map<string, unknown>) {
    if (changed.has('hass') && !this._portfolio) {
      this._discoverPortfolio();
    }
  }

  private _discoverPortfolio() {
    if (!this.hass?.states) return;

    const deviceId = this._config?.device_id;
    this._isAccountTotal = Boolean(deviceId && accountTotalEntryId(this.hass.devices?.[deviceId]));
    if (this._isAccountTotal) return;
    const discovery = discoverPortfoliosForCard(this.hass, deviceId);
    if (discovery.portfolios.length === 0) return;

    this._portfolio = discovery.portfolios[0];
    void this._load();
  }

  private _isDe(): boolean {
    return languageFromHass(this.hass) === 'de';
  }

  private _refresh() {
    this._notice = '';
    void this._load();
  }

  async _load() {
    if (!this.hass || !this._portfolio) return;
    this._loading = true;
    this._error = '';
    this._notEnabled = false;

    try {
      const result = (await this.hass.connection.sendMessagePromise({
        type: 'parqet_deepmetrics/get_snapshot',
        entry_id: this._portfolio.entryId,
        portfolio_id: this._portfolio.portfolioId,
      })) as SnapshotData;
      this._data = result;
    } catch (err: unknown) {
      if (err && typeof err === 'object' && 'code' in err && (err as { code: string }).code === 'not_enabled') {
        this._notEnabled = true;
      } else {
        this._error = t('snapshot.loadError', this.hass);
      }
    } finally {
      this._loading = false;
    }
  }

  private async _takeSnapshot() {
    if (!this.hass || !this._portfolio || this._loading || this._taking) return;
    this._taking = true;
    this._error = '';
    this._notice = '';
    const de = this._isDe();

    try {
      const res = (await this.hass.connection.sendMessagePromise({
        type: 'parqet_deepmetrics/take_snapshot',
        entry_id: this._portfolio.entryId,
        portfolio_id: this._portfolio.portfolioId,
      })) as { status?: string };
      this._notice = res?.status === 'ok'
        ? (de ? 'Neuer Snapshot gespeichert.' : 'New snapshot saved.')
        : (de ? 'Keine Daten für Snapshot vorhanden.' : 'No data available for snapshot.');
      await this._load();
    } catch (err: unknown) {
      if (err && typeof err === 'object' && 'code' in err && (err as { code: string }).code === 'not_enabled') {
        this._notEnabled = true;
      } else {
        this._error = de ? 'Snapshot konnte nicht erstellt werden.' : 'Failed to take snapshot.';
      }
    } finally {
      this._taking = false;
    }
  }

  private _sym(): string {
    return resolveCurrencySymbol(this._config?.currency_symbol, this._data?.currency);
  }

  private _fmtSnapshot(iso: string): string {
    try {
      const dt = new Date(iso);
      if (Number.isNaN(dt.getTime())) return iso;
      return dt.toLocaleString(localeForHass(this.hass), {
        year: 'numeric', month: 'short', day: 'numeric',
        hour: '2-digit', minute: '2-digit',
      });
    } catch {
      return iso;
    }
  }

  private _sorted(): SnapshotHolding[] {
    if (!this._data) return [];
    const sorted = [...this._data.holdings].sort((a, b) => {
      switch (this._sortBy) {
        case 'name': return (a.name ?? '').localeCompare(b.name ?? '');
        case 'value': return (b.current_value ?? 0) - (a.current_value ?? 0);
        case 'pl': return (b.daily_pl ?? 0) - (a.daily_pl ?? 0);
        case 'plPct': return (b.daily_pl_pct ?? 0) - (a.daily_pl_pct ?? 0);
        case 'weight': return (b.weight ?? 0) - (a.weight ?? 0);
        default: return 0;
      }
    });
    return this._sortAsc ? sorted.reverse() : sorted;
  }

  private _toggleSort(col: SnapshotSortCol) {
    if (this._sortBy === col) this._sortAsc = !this._sortAsc;
    else { this._sortBy = col; this._sortAsc = false; }
  }

  private _sortMark(col: SnapshotSortCol): string {
    if (this._sortBy !== col) return '';
    return this._sortAsc ? ' ▲' : ' ▼';
  }

  render() {
    const de = this._isDe();
    const canTakeSnapshot = Boolean(
      this._portfolio &&
      !this._isAccountTotal &&
      !this._notEnabled &&
      this._portfolio.portfolioId !== 'combined_accounts',
    );
    const busy = this._loading || this._taking;

    return html`
      <ha-card class=${this._config?.compact ? 'compact' : ''}>
        ${this._portfolio ? html`
          <div class="header">
            <div class="header-text">
              <div class="eyebrow">Parqet DeepMetrics · Snapshot</div>
              <div class="title-row">
                <span class="title">${this._portfolio.name}</span>
                ${this._data?.snapshot_taken_at ? html`
                  <span class="subtitle">${t('snapshot.compare', this.hass)} ${this._fmtSnapshot(this._data.snapshot_taken_at)}</span>
                ` : ''}
              </div>
            </div>
            <div class="actions">
              <button class="btn btn-primary" type="button" ?disabled=${busy || this._isAccountTotal} @click=${this._refresh}>
                ${this._loading ? (de ? 'Lädt…' : 'Loading…') : (de ? '↻ Aktualisieren' : '↻ Refresh')}
              </button>
              ${canTakeSnapshot ? html`
                <button class="btn btn-accent" type="button" ?disabled=${busy} @click=${this._takeSnapshot}>
                  ${this._taking ? (de ? 'Speichert…' : 'Saving…') : (de ? 'Snapshot setzen' : 'Take snapshot')}
                </button>
              ` : ''}
            </div>
          </div>
        ` : ''}

        ${this._isAccountTotal ? html`<div class="info">${t('snapshot.pickPortfolio', this.hass)}</div>` : ''}
        ${this._notEnabled ? html`<div class="info">${t('snapshot.enable', this.hass)}</div>` : ''}
        ${this._notice && !this._loading && !this._error ? html`<div class="notice">${this._notice}</div>` : ''}
        ${this._loading ? html`<parqet-deepmetrics-loading-spinner .hass=${this.hass}></parqet-deepmetrics-loading-spinner>` : ''}
        ${this._error ? html`<div class="error" role="alert">${this._error}</div>` : ''}

        ${this._data && !this._loading && !this._error ? (() => {
          const d = this._data!;
          const hasSnapshot = d.snapshot_date !== null;
          const limit = this._config?.holdings_limit ?? 50;
          const sorted = this._sorted().slice(0, limit);

          return html`
            ${hasSnapshot ? html`
              <div class="summary">
                <div class="summary-item">
                  <span class="summary-label">${t('common.total', this.hass)}</span>
                  <span class="summary-value">${fmtCurrency(d.total_value, this._sym())}</span>
                </div>
                <div class="summary-item">
                  <span class="summary-label">${t('snapshot.dailyProfitLoss', this.hass)}</span>
                  <span class="summary-value ${valueClass(d.total_daily_pl)}">${fmtCurrency(d.total_daily_pl, this._sym())} (${fmtPct(d.total_daily_pl_pct)})</span>
                </div>
                <div class="summary-item">
                  <span class="summary-label">${de ? 'Positionen' : 'Holdings'}</span>
                  <span class="summary-value muted">${sorted.length}${d.holdings.length > sorted.length ? ` / ${d.holdings.length}` : ''}</span>
                </div>
              </div>
            ` : ''}

            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th class="sortable" @click=${() => this._toggleSort('name')}>${t('common.name', this.hass)}<span class="sort-mark">${this._sortMark('name')}</span></th>
                    <th class="sortable num" @click=${() => this._toggleSort('value')}>${t('common.value', this.hass)}<span class="sort-mark">${this._sortMark('value')}</span></th>
                    ${hasSnapshot ? html`
                      <th class="sortable num" @click=${() => this._toggleSort('pl')}>${t('common.profitLoss', this.hass)}<span class="sort-mark">${this._sortMark('pl')}</span></th>
                      <th class="sortable num" @click=${() => this._toggleSort('plPct')}>${t('common.profitLossPct', this.hass)}<span class="sort-mark">${this._sortMark('plPct')}</span></th>
                    ` : ''}
                    <th class="sortable num" @click=${() => this._toggleSort('weight')}>${t('common.weight', this.hass)}<span class="sort-mark">${this._sortMark('weight')}</span></th>
                  </tr>
                </thead>
                <tbody>
                  ${sorted.map((h) => html`
                    <tr class="holding-row">
                      <td>
                        <div class="holding-name">
                          ${this._config?.show_logo !== false && h.logo ? html`<img class="logo" src=${h.logo} alt="" />` : ''}
                          <span>${h.name}</span>
                        </div>
                      </td>
                      <td class="num val-cell">${fmtCurrency(h.current_value, this._sym())}</td>
                      ${hasSnapshot ? html`
                        <td class="num ${valueClass(h.daily_pl)}">${h.daily_pl != null ? fmtCurrency(h.daily_pl, this._sym()) : '—'}</td>
                        <td class="num ${valueClass(h.daily_pl_pct)}">${h.daily_pl_pct != null ? fmtPct(h.daily_pl_pct) : '—'}</td>
                      ` : ''}
                      <td class="num weight-cell">${(h.weight ?? 0).toFixed(1)}%</td>
                    </tr>
                  `)}
                </tbody>
              </table>
            </div>

            ${!hasSnapshot ? html`<div class="info">${t('snapshot.waiting', this.hass)}</div>` : ''}
          `;
        })() : ''}
      </ha-card>
    `;
  }

  static styles = [css`
    :host {
      display: block;
      --pq-bg-card: linear-gradient(145deg, rgba(20, 25, 39, 0.94), rgba(13, 17, 28, 0.94));
      --pq-bg-header: linear-gradient(145deg, rgba(30, 27, 75, 0.68) 0%, rgba(17, 24, 39, 0.5) 100%);
      --pq-bg-sub: rgba(15, 23, 42, 0.52);
      --pq-border: rgba(148, 163, 184, 0.16);
      --pq-border-sub: rgba(148, 163, 184, 0.14);
      --pq-divider: rgba(148, 163, 184, 0.08);
      --pq-divider-strong: rgba(148, 163, 184, 0.14);
      --pq-text-strong: #f8fafc;
      --pq-text-main: #e2e8f0;
      --pq-text-muted: #94a3b8;
      --pq-indigo-soft: #a5b4fc;
      --pq-indigo-text: #e0e7ff;
      --pq-pos-text: #34d399;
      --pq-neg-text: #fb7185;
      --pq-radius-card: 20px;
      --pq-radius-sub: 14px;
      --pq-shadow-card: 0 10px 28px rgba(0, 0, 0, 0.28);
      --primary-color: #6366f1;
      --secondary-text-color: #94a3b8;
      --divider-color: rgba(148, 163, 184, 0.14);
    }
    ha-card {
      overflow: hidden;
      background: var(--pq-bg-card);
      border: 1px solid var(--pq-border);
      border-radius: var(--pq-radius-card);
      box-shadow: var(--pq-shadow-card);
      color: var(--pq-text-main);
    }
    .header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 16px 18px 14px;
      background: var(--pq-bg-header);
      border-bottom: 1px solid var(--pq-divider-strong);
    }
    .header-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
    .eyebrow {
      font-size: 0.66rem;
      font-weight: 700;
      letter-spacing: 0.09em;
      text-transform: uppercase;
      color: var(--pq-indigo-soft);
    }
    .title-row { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px; }
    .title { font-size: 1.05rem; font-weight: 800; color: var(--pq-text-strong); }
    .subtitle { font-size: 0.74rem; color: var(--pq-text-muted); }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; }
    .btn {
      cursor: pointer;
      font: inherit;
      font-size: 0.74rem;
      font-weight: 700;
      padding: 6px 12px;
      border-radius: 999px;
      white-space: nowrap;
      transition: background 0.15s ease, opacity 0.15s ease;
    }
    .btn-primary {
      background: rgba(99, 102, 241, 0.22);
      border: 1px solid rgba(99, 102, 241, 0.55);
      color: var(--pq-indigo-text);
    }
    .btn-primary:hover:not(:disabled) { background: rgba(99, 102, 241, 0.34); }
    .btn-accent {
      background: rgba(16, 185, 129, 0.16);
      border: 1px solid rgba(16, 185, 129, 0.34);
      color: var(--pq-pos-text);
    }
    .btn-accent:hover:not(:disabled) { background: rgba(16, 185, 129, 0.26); }
    .btn:disabled { opacity: 0.5; cursor: not-allowed; }
    .summary {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
      gap: 10px;
      padding: 14px 16px 8px;
    }
    .summary-item {
      display: flex;
      flex-direction: column;
      gap: 4px;
      background: var(--pq-bg-sub);
      border: 1px solid var(--pq-border-sub);
      border-radius: var(--pq-radius-sub);
      padding: 10px 12px;
    }
    .summary-label {
      font-size: 0.66rem;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--pq-text-muted);
    }
    .summary-value { font-size: 0.96rem; font-weight: 800; color: var(--pq-text-strong); font-variant-numeric: tabular-nums; }
    .summary-value.muted { color: var(--pq-text-main); }
    .table-wrap { overflow-x: auto; padding: 6px 10px 14px; }
    table { width: 100%; border-collapse: collapse; font-size: 0.82rem; color: var(--pq-text-main); }
    th {
      text-align: left;
      padding: 8px;
      font-size: 0.68rem;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--pq-text-muted);
      border-bottom: 1px solid var(--pq-divider-strong);
      user-select: none;
    }
    th.num { text-align: right; }
    td { padding: 9px 8px; border-bottom: 1px solid var(--pq-divider); }
    tbody tr:last-child td { border-bottom: none; }
    td.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
    td.val-cell { color: var(--pq-text-strong); font-weight: 600; }
    td.weight-cell { color: var(--pq-text-muted); }
    .sortable { cursor: pointer; }
    .sortable:hover { color: var(--pq-indigo-soft); }
    .sort-mark { color: var(--pq-indigo-soft); font-size: 0.62rem; }
    .holding-row:hover { background: rgba(99, 102, 241, 0.08); }
    .holding-name { display: flex; align-items: center; gap: 8px; color: var(--pq-text-main); font-weight: 500; }
    .logo { width: 22px; height: 22px; border-radius: 6px; object-fit: contain; background: rgba(255, 255, 255, 0.06); padding: 1px; }
    .positive { color: var(--pq-pos-text); font-weight: 600; }
    .negative { color: var(--pq-neg-text); font-weight: 600; }
    .notice {
      margin: 10px 16px 0;
      padding: 8px 12px;
      background: rgba(16, 185, 129, 0.16);
      border: 1px solid rgba(16, 185, 129, 0.34);
      color: var(--pq-pos-text);
      border-radius: 12px;
      font-size: 0.78rem;
      font-weight: 600;
    }
    .error {
      margin: 10px 16px 0;
      padding: 10px 12px;
      background: rgba(244, 63, 94, 0.16);
      border: 1px solid rgba(244, 63, 94, 0.34);
      color: var(--pq-neg-text);
      border-radius: 12px;
      font-size: 0.8rem;
    }
    .info {
      margin: 12px 16px 14px;
      padding: 16px;
      text-align: center;
      background: var(--pq-bg-sub);
      border: 1px solid var(--pq-border-sub);
      border-radius: var(--pq-radius-sub);
      color: var(--pq-text-muted);
      font-size: 0.84rem;
    }
    ha-card.compact .header { padding: 12px 14px 10px; }
    ha-card.compact .summary { padding: 10px 14px 6px; gap: 8px; }
    ha-card.compact th, ha-card.compact td { padding: 6px; }
  `, narrowTableStyles];
}

registerElement('parqet-deepmetrics-snapshot-card', ParqetSnapshotCard);

declare global {
  interface HTMLElementTagNameMap {
    'parqet-deepmetrics-snapshot-card': ParqetSnapshotCard;
  }
}
