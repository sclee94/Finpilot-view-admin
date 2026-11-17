import { useState, useEffect, useRef, useCallback } from 'react';
import type { ReactNode } from 'react';
import PageLayout from '../../components/PageLayout';
import { apiClient } from '../../api/apiClient';
import { authStorage } from '../../utils/auth';
import { PERMISSIONS } from '../../constants';
import type { ApiResponse, PageResponse } from '../../types/index';
import type { StrategyConfigDTO } from '../strategy/strategyTypes';
import Pagination from '../../components/Pagination';
import { getSymbolName } from '../../constants/symbolNames';
import FilterButtonGroup from '../../components/FilterButtonGroup';
import { useEnterConfirm } from '../../hooks/useEnterConfirm';
import SymbolPicker from '../../components/SymbolPicker';
import { backfillRecommendFromBriefing, categoryLabel, getRecommendSymbols, kstToday, recommendStrengthInfo } from '../../api/symbolApi';
import type { RecommendBackfillResult } from '../../api/symbolApi';
import type { RecommendSymbol } from '../../types/index';
import FollowThroughPanel from './FollowThroughPanel';

// ─── Types ────────────────────────────────────────────────────────────────────

interface BuyEvent {
  time:   string;
  price:  number;
  shares: number;
  action: 'BUY' | 'ADD_LONG';
}

// BacktestDTO (BacktestTradeDTO 포함) — Java @JsonFormat: "yyyy-MM-dd HH:mm"
interface BacktestTrade {
  id:               number;
  backtestResultId: number;
  userUid:          string;
  tradeNo:          number;
  symbol:           string;
  direction:        string;
  entryTime:        string;
  exitTime:         string;
  entryPrice:       number;
  exitPrice:        number;
  shares:           number;
  addCount?:        number;
  buyEvents?:       string;   // JSON 문자열 — addCount>0일 때만 파싱해서 사용
  positionSizePct:  number;
  result:           string;
  returnPct:        number;
  equity:           number;
}

function parseBuyEvents(t: BacktestTrade): BuyEvent[] {
  if (!t.buyEvents) return [];
  try {
    const events = JSON.parse(t.buyEvents);
    return Array.isArray(events) ? events : [];
  } catch {
    return [];
  }
}

// 기간 종료 시 청산 안 된 보유분(포트폴리오 백테스트, 강제청산 꺼진 세션의 이월분) — 수익률(returnPct)엔 이 평가손익이 포함됨
interface OpenPosition {
  symbol:           string;
  direction:        string;
  entryTime:        string;
  lastTime:         string | null;  // 평가 기준 시각(마지막 봉), 그날 데이터 없으면 null(진입가로 평가)
  entryPrice:       number;
  lastPrice:        number;
  shares:           number;
  addCount:         number;
  positionSizePct:  number;
  unrealizedPct:    number;
  unrealizedAmount: number;
}

function parseOpenPositions(r: BacktestResult): OpenPosition[] {
  if (!r.openPositions) return [];
  try {
    const list = JSON.parse(r.openPositions);
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

interface BacktestResult {
  id:               number;
  userUid:          string;
  userName?:        string;
  strategyConfigId: number | null;
  symbol:           string;
  initialCapital?:  number | null;  // 시작 자본금(원) — 2026-10-21 이전 결과는 null
  periodStart:      string;
  periodEnd:        string;
  periodDays:       number;
  totalTrades:      number;
  winRate:          number;
  returnPct:        number;
  mddPct:           number;
  sharpe:           number | null;
  sharpeNote:       string | null;
  openPositions?:   string | null;  // JSON 문자열(OpenPosition[]) — 2026-11-09 이전 결과·미청산 없음이면 null
  strategyTitle?:   string | null;
  createdAt:        string;
  trades?:          BacktestTrade[];
}

// ─── Constants ────────────────────────────────────────────────────────────────

const RESULTS_SIZE = 15;

const RESULT_LABELS: Record<string, string> = {
  TP_THRESHOLD:    '즉시 익절',
  SL_THRESHOLD:    '즉시 손절',
  SCORE_TP:        '익절(스코어)',
  SCORE_SL:        '손절(스코어)',
  RSI_OVERBOUGHT:  '익절(RSI 과매수)',
  EOD_FORCE_CLOSE: '강제청산',
  GAP_DOWN_OPEN:   '갭하락 시가매도',
  IMMEDIATE_SL_5MIN: '5분 즉시손절',
};

function resultLabel(result: string): string {
  return RESULT_LABELS[result] ?? result;
}

function resultBadgeClass(result: string): string {
  if (result === 'TP_THRESHOLD' || result === 'SCORE_TP' || result === 'RSI_OVERBOUGHT') return 'bg-teal-500/20 text-teal-400';
  if (result === 'SL_THRESHOLD' || result === 'SCORE_SL' || result === 'GAP_DOWN_OPEN' || result === 'IMMEDIATE_SL_5MIN') return 'bg-red-500/20 text-red-400';
  return 'bg-zinc-700 text-zinc-400';
}

// 포트폴리오(세션 목록)/랜덤종목/추천종목 백테스트 결과는 symbol 컬럼에 "PORTFOLIO(N종목)"/"RANDOM(카테고리,N종목)"/
// "RECOMMEND(N종목)" 요약 라벨이 저장됨 — 개별 종목이 아니므로 getSymbolName()으로 풀어쓰지 않고 그대로 보여준다.
function isAggregateResult(symbol: string): boolean {
  return symbol.startsWith('PORTFOLIO(') || symbol.startsWith('RANDOM(') || symbol.startsWith('RECOMMEND(');
}

function symbolDisplay(symbol: string): { name: string; code: string | null } {
  if (isAggregateResult(symbol)) return { name: symbol, code: null };
  return { name: getSymbolName(symbol), code: symbol };
}

const DASH = <span className="text-zinc-600">-</span>;

// 진입 전략(direction)별 청산 결과 집계 — 상세 상단 "전략별 매매 요약" 표용.
// 익절은 즉시익절/스코어익절/RSI과매수익절을 합산, 손절 계열은 종류별로 따로 센다.
// 강제청산(EOD_FORCE_CLOSE)은 어느 열에도 안 들어가므로 전체 ≠ 열 합계일 수 있다.
const STRATEGY_ROWS = [
  { direction: 'BULLISH',  label: '불타기' },
  { direction: 'PULLBACK', label: '눌림목' },
  { direction: 'DAYLOW',   label: '당일저점매수' },
] as const;

const EXIT_COLUMNS = [
  { key: 'tp',       label: '익절',            results: ['TP_THRESHOLD', 'SCORE_TP', 'RSI_OVERBOUGHT'], color: 'text-teal-400' },
  { key: 'sl',       label: '손절',            results: ['SCORE_SL'],          color: 'text-red-400' },
  { key: 'slNow',    label: '즉시손절',        results: ['SL_THRESHOLD'],      color: 'text-red-400' },
  { key: 'gapDown',  label: '갭하락 시가매도', results: ['GAP_DOWN_OPEN'],     color: 'text-red-400' },
  { key: 'sl5min',   label: '5분 즉시손절',    results: ['IMMEDIATE_SL_5MIN'], color: 'text-red-400' },
] as const;

const DEFAULT_BACKTEST_CAPITAL = 10_000_000; // Java DEFAULT_PORTFOLIO_BACKTEST_CAPITAL과 동일

// 두 엔진이 거래 로그 returnPct를 다른 기준으로 남긴다:
//  - 포트폴리오 엔진(세션/랜덤/추천 — symbol이 "PORTFOLIO(" 등 요약 라벨): 포지션 자체 수익률(투자비중 미반영)
//  - 단일 엔진(특정 종목): 계좌 대비 기여(포지션 수익률 × 투자비중), equity = 거래 후 계좌 배율
// 그래서 거래 수익률을 단순 합산하면 포트폴리오 결과에선 실제 수익률과 수 배 차이·부호 반전까지 생긴다
// (2026-10-21 랜덤 결과로 확인) — 손익(원)을 엔진별로 정확히 구해 시작 자본금으로 나눈다.
function isPortfolioEngine(symbol: string): boolean {
  return isAggregateResult(symbol);
}

/** 시작 자본금 — 저장값 우선, 없으면 1,000만원 고정인 결과만 추정(세션종목은 당시 KIS 잔고라 알 수 없음 → null) */
function startCapitalOf(result: BacktestResult): number | null {
  if (result.initialCapital) return Number(result.initialCapital);
  return result.symbol.startsWith('PORTFOLIO(') ? null : DEFAULT_BACKTEST_CAPITAL;
}

/** 거래 1건의 실현 손익(원) — 계산 불가(옛 데이터 등)면 null */
function tradePnl(t: BacktestTrade, result: BacktestResult, capital: number | null): number | null {
  const r = Number(t.returnPct) / 100;
  if (isPortfolioEngine(result.symbol)) {
    // 매수 시 현금 = 주식수 × 평균단가, 매도 시 + 주식수 × 평균단가 × (1 + r) → 손익 = 주식수 × 평균단가 × r
    if (t.shares == null || t.entryPrice == null) return null;
    return Number(t.shares) * Number(t.entryPrice) * r;
  }
  // 단일 엔진: equity_after = equity_before × (1 + r) → 이번 거래 손익 = 자본금 × equity_after × r / (1 + r)
  if (capital == null || t.equity == null) return null;
  return capital * Number(t.equity) * r / (1 + r);
}

function strategyExitStats(trades: BacktestTrade[], result: BacktestResult) {
  const capital = startCapitalOf(result);
  return STRATEGY_ROWS.map(row => {
    const ofDirection = trades.filter(t => t.direction === row.direction);
    const wins = ofDirection.filter(t => Number(t.returnPct) > 0).length;
    const pnls = ofDirection.map(t => tradePnl(t, result, capital));
    const pnl = pnls.some(p => p == null) ? null : pnls.reduce<number>((acc, p) => acc + (p as number), 0);
    return {
      ...row,
      total: ofDirection.length,
      // 승률 = 수익(>0) 거래 비율, 수익률 = 전략 손익 합계 ÷ 시작 자본금 (세 전략 합 ≈ 전체 수익률)
      winRate: ofDirection.length > 0 ? (wins / ofDirection.length) * 100 : null,
      pnl,
      retPct:  pnl != null && capital ? (pnl / capital) * 100 : null,
      counts: EXIT_COLUMNS.map(col => ofDirection.filter(t => (col.results as readonly string[]).includes(t.result)).length),
    };
  });
}

// 추가매수가 있던 거래는 매수/추가매수/청산을 각각 별도 행으로 쪼개서 보여준다.
// 없는 거래는 기존처럼 한 줄(진입~청산)로 표시.
function renderTradeRows(t: BacktestTrade, showSymbolCol: boolean) {
  const events = (t.addCount ?? 0) > 0 ? parseBuyEvents(t) : [];

  if (events.length === 0) {
    return (
      <tr key={t.id ?? t.tradeNo} className="hover:bg-zinc-800/40 transition-colors">
        <td className="px-3 py-2.5 text-zinc-500">{t.tradeNo}</td>
        {showSymbolCol && <td className="px-3 py-2.5 text-zinc-300">{t.symbol}</td>}
        <td className="px-3 py-2.5">
          <span className={`px-2 py-0.5 rounded text-xs font-semibold ${
            t.direction === 'BULLISH' ? 'bg-teal-500/20 text-teal-400' : 'bg-orange-500/20 text-orange-400'
          }`}>
            {t.direction === 'BULLISH' ? '불타기' : t.direction === 'PULLBACK' ? '눌림목' : t.direction}
          </span>
        </td>
        <td className="px-3 py-2.5 text-zinc-400">{t.entryTime}</td>
        <td className="px-3 py-2.5 text-zinc-400">{t.exitTime}</td>
        <td className="px-3 py-2.5 text-right text-zinc-300">{Number(t.entryPrice).toLocaleString()}</td>
        <td className="px-3 py-2.5 text-right text-zinc-300">{Number(t.exitPrice).toLocaleString()}</td>
        <td className="px-3 py-2.5 text-right text-zinc-300">{t.shares}</td>
        <td className="px-3 py-2.5 text-right text-zinc-400">{Number(t.positionSizePct).toFixed(1)}%</td>
        <td className="px-3 py-2.5">
          <span className={`px-2 py-0.5 rounded text-xs font-medium ${resultBadgeClass(t.result)}`}>
            {resultLabel(t.result)}
          </span>
        </td>
        <td className={`px-3 py-2.5 text-right font-medium ${Number(t.returnPct) >= 0 ? 'text-teal-400' : 'text-red-400'}`}>
          {Number(t.returnPct) >= 0 ? '+' : ''}{Number(t.returnPct).toFixed(3)}%
        </td>
        <td className="px-3 py-2.5 text-right text-zinc-300">{(Number(t.equity) * 100).toFixed(2)}%</td>
      </tr>
    );
  }

  const rows: ReactNode[] = [];

  events.forEach((ev, idx) => {
    rows.push(
      <tr key={`${t.id ?? t.tradeNo}-buy-${idx}`} className="bg-amber-500/5 hover:bg-amber-500/10 transition-colors">
        <td className="px-3 py-2 text-zinc-500">{t.tradeNo}</td>
        {showSymbolCol && <td className="px-3 py-2 text-zinc-300">{t.symbol}</td>}
        <td className="px-3 py-2">
          <span className={`px-2 py-0.5 rounded text-xs font-semibold ${
            ev.action === 'BUY' ? 'bg-teal-500/20 text-teal-400' : 'bg-amber-500/20 text-amber-400'
          }`}>
            {ev.action === 'BUY' ? '매수' : '추가매수'}
          </span>
        </td>
        <td className="px-3 py-2 text-zinc-400">{ev.time}</td>
        <td className="px-3 py-2 text-zinc-600">{DASH}</td>
        <td className="px-3 py-2 text-right text-zinc-300">{Number(ev.price).toLocaleString()}</td>
        <td className="px-3 py-2 text-right">{DASH}</td>
        <td className="px-3 py-2 text-right text-zinc-300">+{ev.shares}</td>
        <td className="px-3 py-2 text-right">{DASH}</td>
        <td className="px-3 py-2">{DASH}</td>
        <td className="px-3 py-2 text-right">{DASH}</td>
        <td className="px-3 py-2 text-right">{DASH}</td>
      </tr>
    );
  });

  rows.push(
    <tr key={`${t.id ?? t.tradeNo}-exit`} className="bg-amber-500/5 hover:bg-amber-500/10 transition-colors border-b-2 border-b-zinc-700">
      <td className="px-3 py-2.5 text-zinc-500">{t.tradeNo}</td>
      {showSymbolCol && <td className="px-3 py-2.5 text-zinc-300">{t.symbol}</td>}
      <td className="px-3 py-2.5">
        <span className="px-2 py-0.5 rounded text-xs font-semibold bg-red-500/20 text-red-400">청산</span>
      </td>
      <td className="px-3 py-2.5">{DASH}</td>
      <td className="px-3 py-2.5 text-zinc-400">{t.exitTime}</td>
      <td className="px-3 py-2.5 text-right">{DASH}</td>
      <td className="px-3 py-2.5 text-right text-zinc-300">{Number(t.exitPrice).toLocaleString()}</td>
      <td className="px-3 py-2.5 text-right text-zinc-300">{t.shares}(합계)</td>
      <td className="px-3 py-2.5 text-right text-zinc-400">{Number(t.positionSizePct).toFixed(1)}%</td>
      <td className="px-3 py-2.5">
        <span className={`px-2 py-0.5 rounded text-xs font-medium ${resultBadgeClass(t.result)}`}>
          {resultLabel(t.result)}
        </span>
      </td>
      <td className={`px-3 py-2.5 text-right font-medium ${Number(t.returnPct) >= 0 ? 'text-teal-400' : 'text-red-400'}`}>
        {Number(t.returnPct) >= 0 ? '+' : ''}{Number(t.returnPct).toFixed(3)}%
      </td>
      <td className="px-3 py-2.5 text-right text-zinc-300">{(Number(t.equity) * 100).toFixed(2)}%</td>
    </tr>
  );

  return rows;
}

// ─── Trade Detail Modal ───────────────────────────────────────────────────────

function TradeDetailModal({ result, compResults, compPage, compTotalPage, compTotalCount, onCompPageChange, onClose }: {
  result:           BacktestResult;
  compResults:      BacktestResult[];
  compPage:         number;
  compTotalPage:    number;
  compTotalCount:   number;
  onCompPageChange: (page: number) => void;
  onClose:          () => void;
}) {
  const allTrades = result.trades ?? [];
  const openPositions = parseOpenPositions(result);
  const openPnl = openPositions.reduce((sum, p) => sum + Number(p.unrealizedAmount), 0);
  const [showCompare, setShowCompare] = useState(false);
  const [compareTarget, setCompareTarget] = useState<BacktestResult | null>(null);
  const [symbolFilter, setSymbolFilter] = useState<string | null>(null);

  // 종목별 요약 (여러 종목 거래가 섞인 포트폴리오 백테스트 결과에서 종목별로 묶어서 봄)
  const symbolStats = (() => {
    const map = new Map<string, { count: number; wins: number; sumRet: number }>();
    for (const t of allTrades) {
      const s = map.get(t.symbol) ?? { count: 0, wins: 0, sumRet: 0 };
      s.count += 1;
      if (Number(t.returnPct) > 0) s.wins += 1;
      s.sumRet += Number(t.returnPct);
      map.set(t.symbol, s);
    }
    return Array.from(map.entries())
      .map(([symbol, s]) => ({ symbol, ...s, winRate: (s.wins / s.count) * 100 }))
      .sort((a, b) => b.sumRet - a.sumRet);
  })();

  const trades = symbolFilter ? allTrades.filter(t => t.symbol === symbolFilter) : allTrades;
  // 여러 종목 대상 백테스트(세션/랜덤/추천)는 실제 거래 종목이 1개뿐이어도 종목 열을 보여준다 —
  // 제목이 "RECOMMEND(6종목)" 같은 요약 라벨이라 열이 없으면 어떤 종목 거래인지 알 수 없음
  const showSymbolCol = symbolStats.length > 1 || isAggregateResult(result.symbol);

  const COMPARE_FIELDS: { label: string; getValue: (r: BacktestResult) => string; colorFn?: (r: BacktestResult) => string }[] = [
    { label: '총 거래', getValue: r => `${r.totalTrades}건` },
    { label: '승률',   getValue: r => `${Number(r.winRate).toFixed(1)}%`, colorFn: () => 'text-teal-400' },
    { label: '수익률', getValue: r => `${Number(r.returnPct) >= 0 ? '+' : ''}${Number(r.returnPct).toFixed(2)}%`,
      colorFn: r => Number(r.returnPct) >= 0 ? 'text-teal-400' : 'text-red-400' },
    { label: '최대 낙폭', getValue: r => `-${Number(r.mddPct).toFixed(2)}%`, colorFn: () => 'text-red-400' },
    { label: '샤프 지수', getValue: r => r.sharpe != null ? Number(r.sharpe).toFixed(3) : '-' },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-6" onClick={onClose}>
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" />
      <div
        className="relative z-10 w-full max-w-6xl max-h-[90vh] overflow-y-auto bg-zinc-900 rounded-2xl border border-zinc-700 shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between px-6 py-5 border-b border-zinc-800 sticky top-0 bg-zinc-900 z-10">
          <div>
            <h2 className="text-xl font-bold text-white">
              {symbolDisplay(result.symbol).name}
              {symbolDisplay(result.symbol).code && (
                <span className="text-zinc-300 text-base font-normal"> ({symbolDisplay(result.symbol).code})</span>
              )}
              {' '}백테스트 결과
            </h2>
            <div className="flex items-center gap-3 mt-1 flex-wrap">
              <span className="text-xs text-zinc-400 bg-zinc-800 px-2 py-0.5 rounded">
                {result.periodStart} ~ {result.periodEnd}
              </span>
              <span className="text-xs text-zinc-500">{result.periodDays}일</span>
              <span className="text-xs text-zinc-500">{result.createdAt}</span>
            </div>
          </div>
          <div className="flex items-center gap-2 mt-0.5">
            <button
              onClick={() => setShowCompare(v => !v)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                showCompare ? 'bg-teal-500 text-white' : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'
              }`}
            >
              <i className="ri-bar-chart-grouped-line"></i>
              백테스트 결과 비교하기
            </button>
            <button onClick={onClose} className="text-zinc-500 hover:text-zinc-200 transition-colors cursor-pointer">
              <i className="ri-close-line text-xl"></i>
            </button>
          </div>
        </div>

        {/* Compare Panel */}
        {showCompare && (
          <div className="border-b border-zinc-800 px-6 py-4 space-y-4">
            <h3 className="text-sm font-semibold text-zinc-300">백테스트 결과 목록 ({compTotalCount}건)</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-zinc-700 bg-zinc-800/50">
                    <th className="text-left px-3 py-2 text-zinc-400 font-medium">전략명</th>
                    <th className="text-left px-3 py-2 text-zinc-400 font-medium">종목</th>
                    <th className="text-left px-3 py-2 text-zinc-400 font-medium">기간</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800">
                  {compResults.map(r => {
                    const isCurrent = r.id === result.id;
                    const isSelected = compareTarget?.id === r.id;
                    return (
                      <tr
                        key={r.id}
                        onClick={() => !isCurrent && setCompareTarget(isSelected ? null : r)}
                        className={`transition-colors ${
                          isCurrent ? 'bg-teal-500/10' :
                          isSelected ? 'bg-blue-500/10 cursor-pointer' :
                          'hover:bg-zinc-800/40 cursor-pointer'
                        }`}
                      >
                        <td className="px-3 py-2.5 text-zinc-200">
                          {r.strategyTitle ?? '-'}
                          {isCurrent && <span className="ml-2 text-xs text-teal-400 font-medium">현재</span>}
                          {isSelected && <span className="ml-2 text-xs text-blue-400 font-medium">비교 대상</span>}
                        </td>
                        <td className="px-3 py-2.5 text-zinc-400">
                          {symbolDisplay(r.symbol).name}
                          {symbolDisplay(r.symbol).code && (
                            <span className="text-zinc-400 ml-1 text-xs">({symbolDisplay(r.symbol).code})</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-zinc-200">
                          {r.periodStart} ~ {r.periodEnd}
                          <span className="text-zinc-400 ml-1">({r.periodDays}일)</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {compTotalPage > 1 && (
              <Pagination currentPage={compPage} totalPages={compTotalPage} onPageChange={onCompPageChange} />
            )}

            {/* 비교 뷰 */}
            {compareTarget && (
              <div className="mt-2">
                <div className="grid grid-cols-[1fr_auto_1fr] gap-4 items-center">
                  {/* 현재 */}
                  <div className="bg-teal-500/10 border border-teal-500/20 rounded-xl p-4">
                    <p className="text-xs font-semibold text-teal-400 mb-3">현재 — {result.strategyTitle ?? result.symbol}</p>
                    <div className="space-y-2.5">
                      {COMPARE_FIELDS.map(f => (
                        <div key={f.label} className="flex items-center justify-between">
                          <span className="text-xs text-zinc-500">{f.label}</span>
                          <span className={`text-sm font-semibold ${f.colorFn ? f.colorFn(result) : 'text-zinc-200'}`}>
                            {f.getValue(result)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* VS */}
                  <div className="flex flex-col items-center gap-1">
                    <span className="text-xs font-bold text-zinc-500">VS</span>
                  </div>

                  {/* 비교 대상 */}
                  <div className="bg-blue-500/10 border border-blue-500/20 rounded-xl p-4">
                    <p className="text-xs font-semibold text-blue-400 mb-3 text-right">비교 — {compareTarget.strategyTitle ?? compareTarget.symbol}</p>
                    <div className="space-y-2.5">
                      {COMPARE_FIELDS.map(f => (
                        <div key={f.label} className="flex items-center justify-between">
                          <span className={`text-sm font-semibold ${f.colorFn ? f.colorFn(compareTarget) : 'text-zinc-200'}`}>
                            {f.getValue(compareTarget)}
                          </span>
                          <span className="text-xs text-zinc-500">{f.label}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Summary Cards */}
        <div className="px-6 py-4 grid grid-cols-2 sm:grid-cols-4 gap-3 border-b border-zinc-800">
          <div className="bg-zinc-800 rounded-xl px-4 py-3 text-center">
            <p className="text-xs text-zinc-500 mb-1">총 거래</p>
            <p className="text-lg font-bold text-zinc-100">{result.totalTrades}건</p>
          </div>
          <div className="bg-zinc-800 rounded-xl px-4 py-3 text-center">
            <p className="text-xs text-zinc-500 mb-1">승률</p>
            <p className="text-lg font-bold text-teal-400">{Number(result.winRate).toFixed(1)}%</p>
          </div>
          <div className="bg-zinc-800 rounded-xl px-4 py-3 text-center">
            <p className="text-xs text-zinc-500 mb-1">수익률</p>
            <p className={`text-lg font-bold ${Number(result.returnPct) >= 0 ? 'text-teal-400' : 'text-red-400'}`}>
              {Number(result.returnPct) >= 0 ? '+' : ''}{Number(result.returnPct).toFixed(2)}%
            </p>
          </div>
          <div className="bg-zinc-800 rounded-xl px-4 py-3 text-center">
            <p className="text-xs text-zinc-500 mb-1">최대 낙폭</p>
            <p className="text-lg font-bold text-red-400">-{Number(result.mddPct).toFixed(2)}%</p>
          </div>
          {result.sharpe !== null && result.sharpe !== undefined && (
            <div className="bg-zinc-800 rounded-xl px-4 py-3 text-center col-span-2 sm:col-span-4">
              <p className="text-xs text-zinc-500 mb-1">샤프 지수</p>
              <p className="text-lg font-bold text-zinc-100">{Number(result.sharpe).toFixed(3)}</p>
              {result.sharpeNote && <p className="text-xs text-zinc-500 mt-0.5">{result.sharpeNote}</p>}
            </div>
          )}
        </div>

        {/* 전략별 매매 요약 — 진입 전략(불타기/눌림목/당일저점)별 전체 매매 수와 청산 결과 종류별 건수 */}
        {allTrades.length > 0 && (
          <div className="px-6 py-4 space-y-2 border-b border-zinc-800">
            <h3 className="text-sm font-semibold text-zinc-300">전략별 매매 요약</h3>
            <div className="overflow-x-auto rounded-xl border border-zinc-800">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-zinc-700 bg-zinc-800/50">
                    <th className="text-left px-3 py-2 text-zinc-400 font-medium whitespace-nowrap">전략</th>
                    <th className="text-right px-3 py-2 text-zinc-400 font-medium whitespace-nowrap">전체 매매</th>
                    <th className="text-right px-3 py-2 text-zinc-400 font-medium whitespace-nowrap">승률</th>
                    <th className="text-right px-3 py-2 text-zinc-400 font-medium whitespace-nowrap">수익률</th>
                    <th className="text-right px-3 py-2 text-zinc-400 font-medium whitespace-nowrap">손익</th>
                    {EXIT_COLUMNS.map(col => (
                      <th key={col.key} className="text-right px-3 py-2 text-zinc-400 font-medium whitespace-nowrap">{col.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800">
                  {strategyExitStats(allTrades, result).map(s => (
                    <tr key={s.direction} className={s.total === 0 ? 'text-zinc-600' : ''}>
                      <td className={`px-3 py-2.5 font-medium whitespace-nowrap ${s.total === 0 ? '' : 'text-zinc-200'}`}>{s.label}</td>
                      <td className={`px-3 py-2.5 text-right font-semibold ${s.total === 0 ? '' : 'text-zinc-100'}`}>{s.total}건</td>
                      <td className={`px-3 py-2.5 text-right ${s.winRate == null ? '' : 'text-teal-400'}`}>
                        {s.winRate == null ? '-' : `${s.winRate.toFixed(1)}%`}
                      </td>
                      <td className={`px-3 py-2.5 text-right font-medium ${s.total === 0 || s.retPct == null ? '' : s.retPct >= 0 ? 'text-teal-400' : 'text-red-400'}`}>
                        {s.total === 0 || s.retPct == null ? '-' : `${s.retPct >= 0 ? '+' : ''}${s.retPct.toFixed(2)}%`}
                      </td>
                      <td className={`px-3 py-2.5 text-right whitespace-nowrap ${s.total === 0 || s.pnl == null ? '' : s.pnl >= 0 ? 'text-teal-400' : 'text-red-400'}`}>
                        {s.total === 0 || s.pnl == null ? '-' : `${s.pnl >= 0 ? '+' : ''}${Math.round(s.pnl).toLocaleString()}원`}
                      </td>
                      {s.counts.map((n, i) => (
                        <td key={EXIT_COLUMNS[i].key} className={`px-3 py-2.5 text-right ${n > 0 ? EXIT_COLUMNS[i].color : 'text-zinc-600'}`}>
                          {n}건
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-zinc-500">
              승률 = 수익이 난 거래 비율. 수익률 = 해당 전략 거래 손익 합계 ÷ 시작 자본금
              {startCapitalOf(result) != null ? `(${startCapitalOf(result)!.toLocaleString()}원)` : '(이 결과는 시작 자본금 기록이 없어 손익만 표시)'}
              으로, 세 전략 수익률을 더하면 전체 수익률과 거의 같습니다(마감 시 보유 중인 포지션 평가분만큼 차이).
              익절 = 즉시 익절 + 익절(스코어) + 익절(RSI 과매수). 강제청산은 결과별 칸에 포함되지 않습니다.
            </p>
          </div>
        )}

        {/* 종목별 요약 — 종목이 2개 이상 섞인 결과(포트폴리오 백테스트)에서만 표시 */}
        {symbolStats.length > 1 && (
          <div className="px-6 pt-4 space-y-2">
            <h3 className="text-sm font-semibold text-zinc-300">종목별 요약 ({symbolStats.length}종목)</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-zinc-700 bg-zinc-800/50">
                    <th className="text-left px-3 py-2 text-zinc-400 font-medium">종목</th>
                    <th className="text-right px-3 py-2 text-zinc-400 font-medium">거래수</th>
                    <th className="text-right px-3 py-2 text-zinc-400 font-medium">승률</th>
                    <th className="text-right px-3 py-2 text-zinc-400 font-medium">수익률 합계</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800">
                  <tr
                    onClick={() => setSymbolFilter(null)}
                    className={`cursor-pointer transition-colors ${symbolFilter === null ? 'bg-teal-500/10' : 'hover:bg-zinc-800/40'}`}
                  >
                    <td className="px-3 py-2 text-zinc-200 font-medium">전체</td>
                    <td className="px-3 py-2 text-right text-zinc-300">{allTrades.length}</td>
                    <td className="px-3 py-2 text-right text-zinc-300">-</td>
                    <td className="px-3 py-2 text-right text-zinc-300">-</td>
                  </tr>
                  {symbolStats.map(s => (
                    <tr
                      key={s.symbol}
                      onClick={() => setSymbolFilter(prev => prev === s.symbol ? null : s.symbol)}
                      className={`cursor-pointer transition-colors ${symbolFilter === s.symbol ? 'bg-teal-500/10' : 'hover:bg-zinc-800/40'}`}
                    >
                      <td className="px-3 py-2 text-zinc-200">{s.symbol}</td>
                      <td className="px-3 py-2 text-right text-zinc-300">{s.count}</td>
                      <td className="px-3 py-2 text-right text-teal-400">{s.winRate.toFixed(1)}%</td>
                      <td className={`px-3 py-2 text-right font-medium ${s.sumRet >= 0 ? 'text-teal-400' : 'text-red-400'}`}>
                        {s.sumRet >= 0 ? '+' : ''}{s.sumRet.toFixed(2)}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* 기간 종료 시 보유 중(미청산) — 거래 내역엔 청산된 거래만 있어서, 이 평가손익이 수익률에만 들어가고 안 보이던 문제 */}
        {openPositions.length > 0 && (
          <div className="px-6 pt-4 space-y-2">
            <h3 className="text-sm font-semibold text-zinc-300">
              기간 종료 시 보유 중 ({openPositions.length}종목 · 평가손익{' '}
              <span className={openPnl >= 0 ? 'text-teal-400' : 'text-red-400'}>
                {openPnl >= 0 ? '+' : ''}{Math.round(openPnl).toLocaleString()}원
              </span>)
            </h3>
            <div className="overflow-x-auto rounded-xl border border-amber-500/30">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-zinc-700 bg-amber-500/5">
                    <th className="text-left px-3 py-2 text-zinc-400 font-medium whitespace-nowrap">종목</th>
                    <th className="text-left px-3 py-2 text-zinc-400 font-medium whitespace-nowrap">방향</th>
                    <th className="text-left px-3 py-2 text-zinc-400 font-medium whitespace-nowrap">진입 시각</th>
                    <th className="text-left px-3 py-2 text-zinc-400 font-medium whitespace-nowrap">평가 시각</th>
                    <th className="text-right px-3 py-2 text-zinc-400 font-medium whitespace-nowrap">진입가</th>
                    <th className="text-right px-3 py-2 text-zinc-400 font-medium whitespace-nowrap">평가가</th>
                    <th className="text-right px-3 py-2 text-zinc-400 font-medium whitespace-nowrap">수량</th>
                    <th className="text-right px-3 py-2 text-zinc-400 font-medium whitespace-nowrap">비중</th>
                    <th className="text-right px-3 py-2 text-zinc-400 font-medium whitespace-nowrap">평가수익률</th>
                    <th className="text-right px-3 py-2 text-zinc-400 font-medium whitespace-nowrap">평가손익</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800">
                  {openPositions.map((p, i) => (
                    <tr key={`${p.symbol}-${i}`}>
                      <td className="px-3 py-2.5 text-zinc-200 whitespace-nowrap">{p.symbol}</td>
                      <td className="px-3 py-2.5 text-zinc-400 whitespace-nowrap">
                        {p.direction === 'BULLISH' ? '불타기' : p.direction === 'PULLBACK' ? '눌림목' : p.direction === 'DAYLOW' ? '당일저점' : p.direction}
                        {p.addCount > 0 ? ` (+${p.addCount})` : ''}
                      </td>
                      <td className="px-3 py-2.5 text-zinc-400 whitespace-nowrap">{p.entryTime}</td>
                      <td className="px-3 py-2.5 text-zinc-400 whitespace-nowrap">{p.lastTime ?? '-'}</td>
                      <td className="px-3 py-2.5 text-right text-zinc-300">{Number(p.entryPrice).toLocaleString()}</td>
                      <td className="px-3 py-2.5 text-right text-zinc-300">{Number(p.lastPrice).toLocaleString()}</td>
                      <td className="px-3 py-2.5 text-right text-zinc-300">{p.shares}</td>
                      <td className="px-3 py-2.5 text-right text-zinc-400">{Number(p.positionSizePct).toFixed(1)}%</td>
                      <td className={`px-3 py-2.5 text-right font-medium ${Number(p.unrealizedPct) >= 0 ? 'text-teal-400' : 'text-red-400'}`}>
                        {Number(p.unrealizedPct) >= 0 ? '+' : ''}{Number(p.unrealizedPct).toFixed(3)}%
                      </td>
                      <td className={`px-3 py-2.5 text-right whitespace-nowrap ${Number(p.unrealizedAmount) >= 0 ? 'text-teal-400' : 'text-red-400'}`}>
                        {Number(p.unrealizedAmount) >= 0 ? '+' : ''}{Math.round(Number(p.unrealizedAmount)).toLocaleString()}원
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-zinc-500">
              강제청산이 꺼진 세션은 장 마감에 팔지 않고 다음 날로 넘깁니다. 이 보유분은 마지막 봉 종가로 평가해 전체 수익률에
              포함되지만, 아직 청산 전이라 아래 거래 내역과 승률에는 없습니다(평가손익엔 매도 비용 미포함).
              전체 수익률 ≈ 청산된 거래 손익 + 이 평가손익.
            </p>
          </div>
        )}

        {/* Trade Table */}
        <div className="px-6 pb-6 pt-4">
          <h3 className="text-base font-semibold text-zinc-200 mb-3">
            개별 거래 내역 ({trades.length}건{symbolFilter ? ` · ${symbolFilter}` : ''})
          </h3>
          {trades.length === 0 ? (
            <div className="flex items-center justify-center py-12 text-zinc-500">
              거래 내역이 없습니다.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-zinc-700 bg-zinc-800/50">
                    <th className="text-left px-3 py-2.5 text-zinc-400 font-medium">No</th>
                    {showSymbolCol && <th className="text-left px-3 py-2.5 text-zinc-400 font-medium">종목</th>}
                    <th className="text-left px-3 py-2.5 text-zinc-400 font-medium">방향</th>
                    <th className="text-left px-3 py-2.5 text-zinc-400 font-medium">진입 시각</th>
                    <th className="text-left px-3 py-2.5 text-zinc-400 font-medium">청산 시각</th>
                    <th className="text-right px-3 py-2.5 text-zinc-400 font-medium">진입가</th>
                    <th className="text-right px-3 py-2.5 text-zinc-400 font-medium">청산가</th>
                    <th className="text-right px-3 py-2.5 text-zinc-400 font-medium">수량</th>
                    <th className="text-right px-3 py-2.5 text-zinc-400 font-medium">비중</th>
                    <th className="text-left px-3 py-2.5 text-zinc-400 font-medium">청산 사유</th>
                    <th className="text-right px-3 py-2.5 text-zinc-400 font-medium">수익률</th>
                    <th className="text-right px-3 py-2.5 text-zinc-400 font-medium">누적자산</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800">
                  {trades.flatMap(t => renderTradeRows(t, showSymbolCol))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────

export default function TestLog() {
  const loginUser = authStorage.get();
  const isAdmin = (loginUser?.permission ?? 0) >= PERMISSIONS.ADMIN;

  const [strategies,        setStrategies]        = useState<StrategyConfigDTO[]>([]);
  const [selectedStrategyId, setSelectedStrategyId] = useState<number | null>(null);
  const [runSymbol,         setRunSymbol]          = useState('');

  // 백테스트 실행 방식: 특정 종목 1개 vs 유저의 세션 목록 전체(포트폴리오) vs 카테고리 내 랜덤 20종목 vs 오늘 추천종목
  const [backtestType, setBacktestType] = useState<'SYMBOL' | 'PORTFOLIO' | 'RANDOM' | 'RECOMMEND'>('SYMBOL');
  const [recommendApplyForceClose, setRecommendApplyForceClose] = useState(false);
  // 추천종목 백테스트 기간(KST, 기본 오늘 하루) + 그 기간 추천종목 미리보기 (null=조회 중)
  const [recommendFrom, setRecommendFrom] = useState(kstToday);
  const [recommendTo, setRecommendTo] = useState(kstToday);
  const [recommendSymbols, setRecommendSymbols] = useState<RecommendSymbol[] | null | 'error'>(null);
  const [recommendReload, setRecommendReload] = useState(0);   // 복원 저장 후 미리보기 다시 조회
  // 지난 추천 복원(아침 브리핑 → recommend_symbol) — 미리보기 후 저장
  const [backfillOpen, setBackfillOpen] = useState(false);
  const [backfillFrom, setBackfillFrom] = useState('2026-09-01');
  const [backfillTo, setBackfillTo] = useState(kstToday);
  const [backfillBusy, setBackfillBusy] = useState(false);
  const [backfillResult, setBackfillResult] = useState<RecommendBackfillResult | null>(null);
  const upRecommendSymbols = Array.isArray(recommendSymbols) ? recommendSymbols.filter(r => r.direction !== 'DOWN') : [];
  const [portfolioRunMode, setPortfolioRunMode] = useState<'LIVE' | 'PAPER'>('PAPER');
  const [activeOnly, setActiveOnly] = useState(true);
  const [randomCategory, setRandomCategory] = useState<'KOSPI200' | 'NASDAQ100'>('KOSPI200');
  const [randomApplyForceClose, setRandomApplyForceClose] = useState(false);
  const [runApplyForceClose, setRunApplyForceClose] = useState(false);

  const [running, setRunning] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [errorMessage, setErrorMessage] = useState('');
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const handleCancel = () => {
    abortRef.current?.abort();
  };

  const [results,           setResults]           = useState<BacktestResult[]>([]);
  const [resultsLoading,    setResultsLoading]    = useState(false);
  const [resultsPage,       setResultsPage]       = useState(1);
  const [resultsTotalPage,  setResultsTotalPage]  = useState(1);
  const [resultsTotalCount, setResultsTotalCount] = useState(0);

  const [compResults,    setCompResults]    = useState<BacktestResult[]>([]);
  const [compPage,       setCompPage]       = useState(1);
  const [compTotalPage,  setCompTotalPage]  = useState(1);
  const [compTotalCount, setCompTotalCount] = useState(0);

  const [selectedResult, setSelectedResult]     = useState<BacktestResult | null>(null);
  const [detailLoading, setDetailLoading]       = useState(false);
  const [deleteTarget, setDeleteTarget]         = useState<BacktestResult | null>(null);

  // 전략 목록 조회 (공용 전략 + 본인 전략)
  const fetchStrategies = useCallback(async () => {
    const userUid = authStorage.get()?.userUid;
    if (!userUid) return;
    try {
      const res = await apiClient.post<ApiResponse<PageResponse<StrategyConfigDTO>>>(
        '/strategy/getStrategyConfigList',
        { userUid },
      );
      const list = res.data?.content ?? [];
      setStrategies(list);
      setSelectedStrategyId(prev => (prev != null && list.some(s => s.id === prev)) ? prev : (list[0]?.id ?? null));
    } catch { /* silent */ }
  }, []);

  useEffect(() => { fetchStrategies(); }, [fetchStrategies]);

  useEffect(() => {
    if (backtestType !== 'RECOMMEND' || !recommendFrom || !recommendTo || recommendFrom > recommendTo) return;
    let cancelled = false;
    setRecommendSymbols(null);
    getRecommendSymbols(recommendFrom, recommendTo)
      .then(res => { if (!cancelled) setRecommendSymbols(res.status < 400 ? (res.data ?? []) : 'error'); })
      .catch(() => { if (!cancelled) setRecommendSymbols('error'); });
    return () => { cancelled = true; };
  }, [backtestType, recommendFrom, recommendTo, recommendReload]);

  const runBackfill = async (apply: boolean) => {
    if (backfillBusy || backfillFrom > backfillTo) return;
    setBackfillBusy(true);
    try {
      const res = await backfillRecommendFromBriefing(backfillFrom, backfillTo, apply);
      setBackfillResult(res);
      if (apply && !res.error) setRecommendReload(n => n + 1);
    } catch {
      setBackfillResult({ from: backfillFrom, to: backfillTo, apply, inserted: 0, days: [], error: '서버 연결에 실패했습니다.' });
    } finally {
      setBackfillBusy(false);
    }
  };

  // 미리보기를 추천일별로 묶음(상승 예상만)
  const upRecommendByDate = upRecommendSymbols.reduce<Record<string, RecommendSymbol[]>>((acc, r) => {
    (acc[r.recommendDate] ??= []).push(r);
    return acc;
  }, {});

  // Timer cleanup on unmount
  useEffect(() => () => { if (timerRef.current) clearInterval(timerRef.current); }, []);

  // ── API: 결과 목록 조회 ────────────────────────────────────────────────────
  const refreshResults = useCallback(async (uid: string, page = 1) => {
    setResultsLoading(true);
    setResultsPage(page);
    try {
      const res = await apiClient.post<ApiResponse<PageResponse<BacktestResult>>>(
        '/backtest/getBacktestList',
        {
          ...(isAdmin ? { userUid: loginUser?.userUid, viewAll: true } : { userUid: uid }),
          page,
          size: RESULTS_SIZE,
        },
      );
      setResults(res.data?.content ?? []);
      setResultsTotalPage(res.data?.totalPage ?? 1);
      setResultsTotalCount(res.data?.totalCount ?? 0);
    } catch { /* silent */ } finally {
      setResultsLoading(false);
    }
  }, [isAdmin]);

  const refreshCompResults = useCallback(async (uid: string, page = 1) => {
    setCompPage(page);
    try {
      const res = await apiClient.post<ApiResponse<PageResponse<BacktestResult>>>(
        '/backtest/getBacktestList',
        {
          ...(isAdmin ? { userUid: loginUser?.userUid, viewAll: true } : { userUid: uid }),
          page,
          size: RESULTS_SIZE,
        },
      );
      setCompResults(res.data?.content ?? []);
      setCompTotalPage(res.data?.totalPage ?? 1);
      setCompTotalCount(res.data?.totalCount ?? 0);
    } catch { /* silent */ }
  }, [isAdmin]);

  useEffect(() => {
    const userUid = authStorage.get()?.userUid;
    if (userUid) refreshResults(userUid, 1);
  }, [refreshResults]);

  const formatElapsed = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return m > 0 ? `${m}분 ${s}초` : `${s}초`;
  };

  // ── API: 실행 ──────────────────────────────────────────────────────────────
  const handleRun = async () => {
    if (!runSymbol || !selectedStrategyId || running) return;
    const userUid = authStorage.get()?.userUid;
    if (!userUid) return;

    setRunning(true);
    setElapsed(0);
    timerRef.current = setInterval(() => setElapsed(prev => prev + 1), 1000);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const runRes = await apiClient.post<ApiResponse<BacktestResult>>(
        '/finpilot/backtest/run',
        {
          userUid,
          symbol:           runSymbol,
          strategyConfigId: selectedStrategyId,
          applyForceClose:  runApplyForceClose,
        },
        undefined,
        controller.signal,
      );

      if (runRes.data) {
        // 로컬에 끼워넣지 않고 1페이지를 다시 불러옴 — 현재 필터/페이지와 무관하게 삽입되는 것 방지
        // (results.length>0이라 스피너로 갈아엎히지 않고 조용히 갱신됨)
        refreshResults(userUid, 1);
      } else {
        setErrorMessage(runRes.message || '백테스트 실행에 실패했습니다.');
      }
    } catch {
      setErrorMessage(controller.signal.aborted ? '백테스트를 취소했습니다.' : '서버 연결에 실패했습니다.');
    } finally {
      if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; }
      abortRef.current = null;
      setRunning(false);
    }
  };

  // ── API: 실행 (포트폴리오 — 유저의 세션 목록 전체를 실전과 동일하게 동시 시뮬레이션) ──
  const handleRunPortfolio = async () => {
    if (running) return;
    const userUid = authStorage.get()?.userUid;
    if (!userUid) return;

    setRunning(true);
    setElapsed(0);
    timerRef.current = setInterval(() => setElapsed(prev => prev + 1), 1000);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const runRes = await apiClient.post<ApiResponse<BacktestResult>>(
        '/finpilot/backtest/portfolio/run',
        {
          userUid,
          mode:       portfolioRunMode,
          activeOnly,
        },
        undefined,
        controller.signal,
      );

      if (runRes.data) {
        refreshResults(userUid, 1);
      } else {
        setErrorMessage(runRes.message || '백테스트 실행에 실패했습니다.');
      }
    } catch {
      setErrorMessage(controller.signal.aborted ? '백테스트를 취소했습니다.' : '서버 연결에 실패했습니다.');
    } finally {
      if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; }
      abortRef.current = null;
      setRunning(false);
    }
  };

  // ── API: 실행 (랜덤 종목 — 카테고리 안에서 무작위 20종목에 단일 전략 일괄적용) ──
  const handleRunRandom = async () => {
    if (!selectedStrategyId || running) return;
    const userUid = authStorage.get()?.userUid;
    if (!userUid) return;

    setRunning(true);
    setElapsed(0);
    timerRef.current = setInterval(() => setElapsed(prev => prev + 1), 1000);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const runRes = await apiClient.post<ApiResponse<BacktestResult>>(
        '/finpilot/backtest/random/run',
        {
          userUid,
          category:          randomCategory,
          strategyConfigId:  selectedStrategyId,
          applyForceClose:   randomApplyForceClose,
        },
        undefined,
        controller.signal,
      );

      if (runRes.data) {
        refreshResults(userUid, 1);
      } else {
        setErrorMessage(runRes.message || '백테스트 실행에 실패했습니다.');
      }
    } catch {
      setErrorMessage(controller.signal.aborted ? '백테스트를 취소했습니다.' : '서버 연결에 실패했습니다.');
    } finally {
      if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; }
      abortRef.current = null;
      setRunning(false);
    }
  };

  // ── API: 실행 (추천종목 — 기간 내 날짜별 브리핑 추천종목(상승 예상)에 단일 전략 일괄적용) ──
  const handleRunRecommend = async () => {
    if (!selectedStrategyId || running) return;
    const userUid = authStorage.get()?.userUid;
    if (!userUid) return;

    setRunning(true);
    setElapsed(0);
    timerRef.current = setInterval(() => setElapsed(prev => prev + 1), 1000);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const runRes = await apiClient.post<ApiResponse<BacktestResult>>(
        '/finpilot/backtest/recommend/run',
        {
          userUid,
          strategyConfigId:  selectedStrategyId,
          applyForceClose:   recommendApplyForceClose,
          startDate:         recommendFrom,
          endDate:           recommendTo,
        },
        undefined,
        controller.signal,
      );

      if (runRes.data) {
        refreshResults(userUid, 1);
      } else {
        setErrorMessage(runRes.message || '백테스트 실행에 실패했습니다.');
      }
    } catch {
      setErrorMessage(controller.signal.aborted ? '백테스트를 취소했습니다.' : '서버 연결에 실패했습니다.');
    } finally {
      if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; }
      abortRef.current = null;
      setRunning(false);
    }
  };

  // ── API: 단건 조회 (trades 포함) ───────────────────────────────────────────
  const handleResultClick = async (result: BacktestResult) => {
    const userUid = authStorage.get()?.userUid;
    setDetailLoading(true);
    setSelectedResult(result); // 팝업 즉시 열기 (로딩 표시)
    if (userUid) refreshCompResults(userUid, 1);
    try {
      const res = await apiClient.post<ApiResponse<BacktestResult>>(
        '/backtest/getBacktest',
        { id: result.id, userUid },
      );
      if (res.data) setSelectedResult(res.data);
    } catch { /* silent */ } finally {
      setDetailLoading(false);
    }
  };

  // ── API: 삭제 ──────────────────────────────────────────────────────────────
  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return;
    const userUid = authStorage.get()?.userUid;
    const target = deleteTarget;
    const prevResults = results;
    const prevCount = resultsTotalCount;
    // 즉시 목록에서 제거 — 실패 시 복원
    setResults(prev => prev.filter(r => r.id !== target.id));
    setResultsTotalCount(prev => Math.max(0, prev - 1));
    if (selectedResult?.id === target.id) setSelectedResult(null);
    try {
      // deleteBacktest는 성공해도 data를 안 돌려주므로(항상 null) status로 성공 여부 판단
      const res = await apiClient.delete<ApiResponse<BacktestResult>>(
        '/backtest/deleteBacktest',
        { id: target.id, userUid },
      );
      if (res.status !== 200) {
        setResults(prevResults);
        setResultsTotalCount(prevCount);
        setErrorMessage(res.message || '삭제에 실패했습니다.');
      }
    } catch {
      setResults(prevResults);
      setResultsTotalCount(prevCount);
      setErrorMessage('삭제에 실패했습니다.');
    } finally {
      setDeleteTarget(null);
    }
  };

  // 커스텀 확인/에러 팝업은 브라우저 네이티브 confirm/alert과 달리 Enter 키를 기본 지원하지
  // 않으므로 직접 연결 (에러 팝업은 확인 버튼 하나뿐이라 Enter=닫기)
  useEnterConfirm(!!deleteTarget, handleDeleteConfirm);
  useEnterConfirm(!!errorMessage, () => setErrorMessage(''));

  return (
    <PageLayout>
      {/* 거래 내역 팝업 */}
      {selectedResult && !detailLoading && (
        <TradeDetailModal
          result={selectedResult}
          compResults={compResults}
          compPage={compPage}
          compTotalPage={compTotalPage}
          compTotalCount={compTotalCount}
          onCompPageChange={page => { const uid = authStorage.get()?.userUid; if (uid) refreshCompResults(uid, page); }}
          onClose={() => setSelectedResult(null)}
        />
      )}

      {/* 실행 실패 팝업 */}
      {errorMessage && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center px-4 bg-black/50"
          onKeyDown={e => { if (e.key === 'Enter') setErrorMessage(''); }}
          tabIndex={-1}
          ref={el => el?.focus()}
        >
          <div className="bg-zinc-800 border border-zinc-700 rounded-2xl shadow-2xl w-full max-w-xs p-6 text-center space-y-4">
            <div className="w-12 h-12 bg-red-500/20 rounded-full flex items-center justify-center mx-auto">
              <i className="ri-error-warning-line text-red-400 text-2xl"></i>
            </div>
            <p className="text-sm text-zinc-200">{errorMessage}</p>
            <button
              onClick={() => setErrorMessage('')}
              className="w-full py-2.5 bg-teal-600 hover:bg-teal-700 text-white text-sm font-semibold rounded-lg transition-colors cursor-pointer"
            >
              확인
            </button>
          </div>
        </div>
      )}

      {/* 로딩 오버레이 (단건 조회 중) */}
      {detailLoading && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <i className="ri-loader-4-line animate-spin text-teal-400 text-4xl"></i>
        </div>
      )}

      {/* 삭제 확인 팝업 */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-6" onClick={() => setDeleteTarget(null)}>
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" />
          <div className="relative z-10 bg-zinc-900 border border-zinc-700 rounded-2xl shadow-2xl w-full max-w-sm p-6 space-y-4" onClick={e => e.stopPropagation()}>
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-full bg-red-500/15 flex items-center justify-center shrink-0">
                <i className="ri-delete-bin-line text-red-400 text-lg"></i>
              </div>
              <div>
                <p className="text-base font-semibold text-zinc-100">결과 삭제</p>
                <p className="text-sm text-zinc-400 mt-0.5">거래 내역도 함께 삭제됩니다.</p>
              </div>
            </div>
            <div className="bg-zinc-800 rounded-lg px-4 py-2.5">
              <p className="text-sm font-medium text-zinc-200">{deleteTarget.symbol}</p>
              <p className="text-xs text-zinc-500 mt-0.5">{deleteTarget.periodStart} ~ {deleteTarget.periodEnd} · {deleteTarget.createdAt}</p>
            </div>
            <div className="flex gap-2 pt-1">
              <button onClick={() => setDeleteTarget(null)}
                className="flex-1 py-2.5 text-sm font-medium bg-zinc-800 hover:bg-zinc-700 text-zinc-300 rounded-lg transition-colors cursor-pointer">
                취소
              </button>
              <button onClick={handleDeleteConfirm}
                className="flex-1 py-2.5 text-sm font-semibold bg-red-500 hover:bg-red-400 text-white rounded-lg transition-colors cursor-pointer">
                삭제
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-zinc-100">백테스트</h1>

        {/* 백테스트 실행 — 일반 사용자만 표시 */}
        {!isAdmin && <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-lg font-semibold text-zinc-200">백테스트 실행</h2>
              <p className="text-xs text-zinc-500 mt-0.5">실전투자와 동일한 전략 로직으로 최근 60일치 데이터를 검증합니다.</p>
            </div>
            {running && (
              <span className="flex items-center gap-2 text-sm text-teal-400">
                <span className="w-2 h-2 rounded-full bg-teal-400 animate-pulse"></span>
                실행 중 ({formatElapsed(elapsed)})
              </span>
            )}
          </div>

          {/* 백테스트 방식: 특정 종목 1개 vs 세션 목록 전체(포트폴리오) */}
          <div className="mb-4">
            <label className="block text-sm font-medium text-zinc-300 mb-1.5">백테스트 방식</label>
            <FilterButtonGroup
              options={[
                { id: 'SYMBOL',    label: '특정 종목' },
                { id: 'PORTFOLIO', label: '세션 종목 (포트폴리오)' },
                { id: 'RANDOM',    label: '랜덤 종목' },
                { id: 'RECOMMEND', label: '추천 종목' },
              ]}
              value={backtestType}
              onChange={id => setBacktestType(id as 'SYMBOL' | 'PORTFOLIO' | 'RANDOM' | 'RECOMMEND')}
            />
          </div>

          {backtestType === 'SYMBOL' ? (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6">
              <div>
                <label className="block text-sm font-medium text-zinc-300 mb-1.5">종목</label>
                <SymbolPicker value={runSymbol} onChange={setRunSymbol} disabled={running} />
              </div>
              <div>
                <label className="block text-sm font-medium text-zinc-300 mb-1.5">전략 설정</label>
                <select
                  value={selectedStrategyId ?? ''}
                  onChange={e => setSelectedStrategyId(e.target.value ? Number(e.target.value) : null)}
                  disabled={running || strategies.length === 0}
                  className="w-full bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2.5 text-sm text-zinc-100 focus:outline-none focus:border-teal-500 transition-colors disabled:opacity-50"
                >
                  {strategies.length === 0 && <option value="">전략 설정이 없습니다</option>}
                  {strategies.map(s => (
                    <option key={s.id} value={s.id}>
                      {s.name || `전략 #${s.id}`} (익절 +{s.takeProfitPct}% · 손절 -{s.stopLossPct}%)
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-zinc-300 mb-1.5">15:18 강제청산</label>
                <button
                  type="button"
                  onClick={() => setRunApplyForceClose(v => !v)}
                  disabled={running}
                  className="w-full flex items-center justify-between bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2.5 disabled:opacity-50 cursor-pointer"
                >
                  <span className="text-sm text-zinc-200">{runApplyForceClose ? '적용함' : '적용 안 함(이월)'}</span>
                  <span className={`relative w-11 h-6 rounded-full transition-colors ${runApplyForceClose ? 'bg-teal-500' : 'bg-zinc-600'}`}>
                    <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform ${runApplyForceClose ? 'translate-x-5' : 'translate-x-0'}`} />
                  </span>
                </button>
              </div>
            </div>
          ) : backtestType === 'PORTFOLIO' ? (
            <div className="mb-6 space-y-4">
              <p className="text-xs text-zinc-500">
                보유 중인 트레이딩 세션 종목 전체를 실전/모의투자와 동일한 방식(불타기 Top2 필터, 세션별 전략 설정, KIS 실잔고 기준 시드머니)으로 동시 시뮬레이션합니다.
                추천세션은 그날 하루짜리라 제외되며, 추천 종목은 '추천 종목' 백테스트로 확인하세요.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-zinc-300 mb-1.5">투자 모드</label>
                  <div className="flex bg-zinc-800 rounded-lg p-1 gap-1">
                    {(['LIVE', 'PAPER'] as const).map(m => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setPortfolioRunMode(m)}
                        disabled={running}
                        className={`flex-1 px-4 py-1.5 text-sm font-semibold rounded-md transition-colors cursor-pointer disabled:opacity-50 ${
                          portfolioRunMode === m ? 'bg-amber-500 text-white' : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        <i className={`${m === 'LIVE' ? 'ri-live-line' : 'ri-test-tube-line'} mr-1.5`}></i>
                        {m === 'LIVE' ? '실전투자' : '모의투자'}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <label className="block text-sm font-medium text-zinc-300 mb-1.5">대상 세션</label>
                  <button
                    type="button"
                    onClick={() => setActiveOnly(v => !v)}
                    disabled={running}
                    className="w-full flex items-center justify-between bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2.5 disabled:opacity-50 cursor-pointer"
                  >
                    <span className="text-sm text-zinc-200">{activeOnly ? '활성(active) 세션만' : '전체 세션'}</span>
                    <span className={`relative w-11 h-6 rounded-full transition-colors ${activeOnly ? 'bg-teal-500' : 'bg-zinc-600'}`}>
                      <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform ${activeOnly ? 'translate-x-5' : 'translate-x-0'}`} />
                    </span>
                  </button>
                </div>
              </div>
            </div>
          ) : backtestType === 'RECOMMEND' ? (
            <div className="mb-6 space-y-4">
              <div className="text-xs text-zinc-500 space-y-1">
                <p>
                  선택한 기간의 아침 뉴스브리핑 추천 종목 중 <span className="text-teal-400">상승 예상</span> 종목에 선택한 전략을 동일하게 적용해,
                  포트폴리오처럼 동시에 시뮬레이션합니다 (시드머니 1,000만원 가정).
                </p>
                <p>
                  날짜마다 <span className="text-zinc-300">그날 추천된 종목만 신규 매수</span>하고, 장 마감 때 보유 중인 종목은 실제 추천세션처럼
                  <span className="text-zinc-300"> 다음 날로 이어서</span> 익절·손절 규칙대로 운용합니다. 한 번 매도한 종목은 그날 다시 사지 않습니다(실제 추천세션은 청산 시 삭제).
                  평균 거래량·등급 같은 판단 지표는 이전 데이터로 계산합니다.
                </p>
                <p>
                  실제 추천세션과 똑같이 <span className="text-zinc-300">09:00부터 신규 매수</span>하고(매매 시작 시각 설정과 무관), 매수 마감은 일반 종목과 같습니다(15:18 강제청산 적용 시 15:00까지, 미적용 시 장 마감까지).
                </p>
                <p>
                  브리핑의 상승강도에 따라 종목마다 매수 조건을 자동 완화합니다 — 약 0% · 중 25% · 강 50% · 매우강 75%
                  (거래량 기준·ADX 추세강도·눌림목 하락폭/RSI만 완화, 추격 방지·상승 패턴 확인·매도/손절은 그대로).
                </p>
                <p>
                  하락 예상 종목은 실전 추천세션과 동일하게 제외됩니다. 추천 기록은 2026-10-28부터 날짜별로 쌓이며, 그 이전 날짜는
                  아침 브리핑에서 복원된 날만 조회됩니다. 휴장일·장 시작 전 날짜는 매매 없이 건너뜁니다.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-zinc-300 mb-1.5">시작일</label>
                  <input
                    type="date"
                    value={recommendFrom}
                    max={recommendTo || kstToday()}
                    onChange={e => setRecommendFrom(e.target.value)}
                    disabled={running}
                    className="w-full bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2.5 text-sm text-zinc-100 focus:outline-none focus:border-teal-500 transition-colors disabled:opacity-50 [color-scheme:dark]"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-zinc-300 mb-1.5">종료일</label>
                  <input
                    type="date"
                    value={recommendTo}
                    min={recommendFrom}
                    max={kstToday()}
                    onChange={e => setRecommendTo(e.target.value)}
                    disabled={running}
                    className="w-full bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2.5 text-sm text-zinc-100 focus:outline-none focus:border-teal-500 transition-colors disabled:opacity-50 [color-scheme:dark]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-zinc-300 mb-1.5">
                  기간 내 추천 종목 (상승 예상)
                  {Object.keys(upRecommendByDate).length > 0 && (
                    <span className="ml-2 text-xs font-normal text-zinc-500">
                      {Object.keys(upRecommendByDate).length}일 · {upRecommendSymbols.length}건
                    </span>
                  )}
                </label>
                {recommendFrom > recommendTo ? (
                  <p className="text-sm text-red-400">시작일이 종료일보다 늦습니다.</p>
                ) : recommendSymbols === null ? (
                  <p className="text-sm text-zinc-500">불러오는 중...</p>
                ) : recommendSymbols === 'error' ? (
                  <p className="text-sm text-red-400">추천 종목을 불러오지 못했습니다.</p>
                ) : upRecommendSymbols.length === 0 ? (
                  <p className="text-sm text-zinc-500">선택한 기간에 추천된 종목이 없습니다.</p>
                ) : (
                  <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                    {Object.entries(upRecommendByDate).map(([date, list]) => (
                      <div key={date} className="flex flex-col sm:flex-row sm:items-start gap-1.5 sm:gap-3">
                        <span className="shrink-0 text-xs text-zinc-400 sm:w-20 sm:pt-1.5">{date}</span>
                        <div className="flex flex-wrap gap-2">
                          {list.map(r => (
                            <div key={`${date}-${r.symbol}`} className="px-3 py-1.5 bg-zinc-800 border border-zinc-700 rounded-lg">
                              <span className="text-sm text-zinc-200">{r.symbolName ?? getSymbolName(r.symbol)}</span>
                              {r.category && <span className="ml-1.5 text-xs text-teal-400">{categoryLabel(r.category)}</span>}
                              <span className="ml-1.5 text-xs text-amber-400">
                                상승 {recommendStrengthInfo(r.strength).label}
                                {recommendStrengthInfo(r.strength).relaxPct > 0 && ` · ${recommendStrengthInfo(r.strength).relaxPct}% 완화`}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="border border-zinc-800 rounded-lg">
                <button
                  type="button"
                  onClick={() => setBackfillOpen(v => !v)}
                  className="w-full flex items-center justify-between px-3 py-2.5 text-sm text-zinc-300 cursor-pointer"
                >
                  <span>지난 추천 복원 (아침 브리핑에서)</span>
                  <i className={backfillOpen ? 'ri-arrow-up-s-line' : 'ri-arrow-down-s-line'} />
                </button>
                {backfillOpen && (
                  <div className="px-3 pb-3 space-y-3">
                    <p className="text-xs text-zinc-500">
                      2026-10-28 이전 추천 기록은 지워졌기 때문에, 아침 브리핑 글의 표(종목명 · "상승 / 중 / 4" 형식)에서 종목·방향·강도를 뽑아 복원합니다.
                      먼저 <span className="text-zinc-300">미리보기</span>로 결과를 확인한 뒤 저장하세요. 추천 기록이 이미 있는 날짜는 건드리지 않습니다.
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <input type="date" value={backfillFrom} max={backfillTo} onChange={e => setBackfillFrom(e.target.value)} disabled={backfillBusy}
                        className="w-full bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-zinc-100 focus:outline-none focus:border-teal-500 disabled:opacity-50 [color-scheme:dark]" />
                      <input type="date" value={backfillTo} min={backfillFrom} max={kstToday()} onChange={e => setBackfillTo(e.target.value)} disabled={backfillBusy}
                        className="w-full bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-zinc-100 focus:outline-none focus:border-teal-500 disabled:opacity-50 [color-scheme:dark]" />
                    </div>
                    <div className="flex gap-2">
                      <button type="button" onClick={() => runBackfill(false)} disabled={backfillBusy || backfillFrom > backfillTo}
                        className="px-4 py-2 rounded-lg text-sm bg-zinc-700 hover:bg-zinc-600 text-zinc-100 disabled:opacity-50 cursor-pointer">
                        {backfillBusy ? '처리 중...' : '미리보기'}
                      </button>
                      <button type="button" onClick={() => runBackfill(true)}
                        disabled={backfillBusy || !backfillResult || backfillResult.apply || !backfillResult.days.some(d => d.status === 'PREVIEW')}
                        className="px-4 py-2 rounded-lg text-sm bg-teal-600 hover:bg-teal-500 text-white disabled:opacity-40 cursor-pointer">
                        저장
                      </button>
                    </div>
                    {backfillResult && (
                      backfillResult.error ? (
                        <p className="text-sm text-red-400">{backfillResult.error}</p>
                      ) : (
                        <div className="space-y-1.5 max-h-72 overflow-y-auto pr-1 text-xs">
                          <p className="text-zinc-400">
                            아침 브리핑 {backfillResult.days.length}건
                            {backfillResult.apply ? ` · ${backfillResult.inserted}건 저장됨` : ' · 미리보기(저장 안 됨)'}
                          </p>
                          {backfillResult.days.map(d => (
                            <div key={`${d.date}-${d.briefingId}`} className="text-zinc-400">
                              <span className="text-zinc-300">{d.date}</span>{' '}
                              {d.status === 'SKIPPED_EXISTING' ? <span className="text-zinc-500">기록 있음(건너뜀)</span>
                                : d.status === 'NO_SYMBOLS' ? <span className="text-amber-400">표에서 종목을 찾지 못함</span>
                                : (d.symbols ?? []).map(s => `${s.name ?? s.symbol}(${s.direction === 'UP' ? '상승' : '하락'} ${recommendStrengthInfo(s.strength).label})`).join(', ')}
                              {d.unresolved && d.unresolved.length > 0 && (
                                <span className="text-amber-400"> · 인식 못한 이름: {d.unresolved.join(', ')}</span>
                              )}
                            </div>
                          ))}
                        </div>
                      )
                    )}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-zinc-300 mb-1.5">전략 설정 (전 종목 일괄 적용)</label>
                  <select
                    value={selectedStrategyId ?? ''}
                    onChange={e => setSelectedStrategyId(e.target.value ? Number(e.target.value) : null)}
                    disabled={running || strategies.length === 0}
                    className="w-full bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2.5 text-sm text-zinc-100 focus:outline-none focus:border-teal-500 transition-colors disabled:opacity-50"
                  >
                    {strategies.length === 0 && <option value="">전략 설정이 없습니다</option>}
                    {strategies.map(s => (
                      <option key={s.id} value={s.id}>
                        {s.name || `전략 #${s.id}`} (익절 +{s.takeProfitPct}% · 손절 -{s.stopLossPct}%)
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-zinc-300 mb-1.5">15:18 강제청산</label>
                  <button
                    type="button"
                    onClick={() => setRecommendApplyForceClose(v => !v)}
                    disabled={running}
                    className="w-full flex items-center justify-between bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2.5 disabled:opacity-50 cursor-pointer"
                  >
                    <span className="text-sm text-zinc-200">{recommendApplyForceClose ? '적용함' : '적용 안 함(장마감 평가액 기준)'}</span>
                    <span className={`relative w-11 h-6 rounded-full transition-colors ${recommendApplyForceClose ? 'bg-teal-500' : 'bg-zinc-600'}`}>
                      <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform ${recommendApplyForceClose ? 'translate-x-5' : 'translate-x-0'}`} />
                    </span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="mb-6 space-y-4">
              <p className="text-xs text-zinc-500">
                선택한 카테고리(코스피200/나스닥100) 안에서 무작위로 20종목을 뽑아, 한 가지 전략을 전 종목에 동일하게 적용해 포트폴리오처럼 동시 시뮬레이션합니다.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-sm font-medium text-zinc-300 mb-1.5">종목 카테고리</label>
                  <div className="flex bg-zinc-800 rounded-lg p-1 gap-1">
                    {([{ id: 'KOSPI200', label: '코스피200' }, { id: 'NASDAQ100', label: '나스닥100' }] as const).map(c => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => setRandomCategory(c.id)}
                        disabled={running}
                        className={`flex-1 px-4 py-1.5 text-sm font-semibold rounded-md transition-colors cursor-pointer disabled:opacity-50 ${
                          randomCategory === c.id ? 'bg-teal-500 text-white' : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {c.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <label className="block text-sm font-medium text-zinc-300 mb-1.5">15:18 강제청산</label>
                  <button
                    type="button"
                    onClick={() => setRandomApplyForceClose(v => !v)}
                    disabled={running}
                    className="w-full flex items-center justify-between bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2.5 disabled:opacity-50 cursor-pointer"
                  >
                    <span className="text-sm text-zinc-200">{randomApplyForceClose ? '적용함' : '적용 안 함(이월)'}</span>
                    <span className={`relative w-11 h-6 rounded-full transition-colors ${randomApplyForceClose ? 'bg-teal-500' : 'bg-zinc-600'}`}>
                      <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform ${randomApplyForceClose ? 'translate-x-5' : 'translate-x-0'}`} />
                    </span>
                  </button>
                </div>
                <div>
                  <label className="block text-sm font-medium text-zinc-300 mb-1.5">전략 설정 (전 종목 일괄 적용)</label>
                  <select
                    value={selectedStrategyId ?? ''}
                    onChange={e => setSelectedStrategyId(e.target.value ? Number(e.target.value) : null)}
                    disabled={running || strategies.length === 0}
                    className="w-full bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2.5 text-sm text-zinc-100 focus:outline-none focus:border-teal-500 transition-colors disabled:opacity-50"
                  >
                    {strategies.length === 0 && <option value="">전략 설정이 없습니다</option>}
                    {strategies.map(s => (
                      <option key={s.id} value={s.id}>
                        {s.name || `전략 #${s.id}`} (익절 +{s.takeProfitPct}% · 손절 -{s.stopLossPct}%)
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          )}

          {/* Loading Bar */}
          {running && (
            <div className="mb-4 bg-zinc-800 rounded-xl p-4 flex items-center gap-4">
              <i className="ri-loader-4-line animate-spin text-teal-400 text-xl shrink-0"></i>
              <div className="flex-1">
                <p className="text-sm text-zinc-300 font-medium">백테스트 실행 중...</p>
                <p className="text-xs text-zinc-500 mt-0.5">결과 분석까지 최대 1~2분 소요될 수 있습니다.</p>
                <div className="mt-2 h-1 bg-zinc-700 rounded-full overflow-hidden">
                  <div className="h-full bg-teal-500 rounded-full animate-pulse w-full"></div>
                </div>
              </div>
              <span className="text-sm text-zinc-400 font-mono shrink-0">{formatElapsed(elapsed)}</span>
              <button
                onClick={handleCancel}
                className="shrink-0 px-3 py-1.5 rounded-lg text-xs font-medium bg-zinc-700 hover:bg-rose-500/20 hover:text-rose-400 text-zinc-300 transition-colors cursor-pointer"
              >
                취소
              </button>
            </div>
          )}

          <button
            onClick={
              backtestType === 'SYMBOL' ? handleRun :
              backtestType === 'PORTFOLIO' ? handleRunPortfolio :
              backtestType === 'RECOMMEND' ? handleRunRecommend :
              handleRunRandom
            }
            disabled={
              backtestType === 'SYMBOL' ? (!runSymbol || !selectedStrategyId || running) :
              backtestType === 'RANDOM' ? (!selectedStrategyId || running) :
              backtestType === 'RECOMMEND' ? (!selectedStrategyId || upRecommendSymbols.length === 0 || running) :
              running
            }
            className={`flex items-center gap-2 px-6 py-3 rounded-xl text-base font-semibold transition-colors ${
              (backtestType === 'SYMBOL' ? (!runSymbol || !selectedStrategyId || running) :
               backtestType === 'RANDOM' ? (!selectedStrategyId || running) :
               backtestType === 'RECOMMEND' ? (!selectedStrategyId || upRecommendSymbols.length === 0 || running) :
               running)
                ? 'bg-zinc-700 text-zinc-500 cursor-not-allowed'
                : 'bg-teal-500 hover:bg-teal-400 text-white cursor-pointer'
            }`}
          >
            {running
              ? <><i className="ri-loader-4-line animate-spin text-lg"></i>실행 중...</>
              : <><i className="ri-play-fill text-lg"></i>실행하기</>
            }
          </button>
        </div>}

        {/* 급상승 추적 — 장중 5분 기록으로 5분 급상승 종목의 이후 흐름 확인(조회 전용) */}
        <FollowThroughPanel />

        {/* Backtest Result Board */}
        <div className="bg-zinc-900 border border-zinc-800 rounded-2xl overflow-hidden">
          <div className="px-6 py-4 border-b border-zinc-800 flex items-center justify-between">
            <h2 className="text-lg font-semibold text-zinc-200">백테스트 결과</h2>
            <div className="flex items-center gap-3">
              <span className="text-sm text-zinc-500">총 {resultsTotalCount}건</span>
              <button
                onClick={() => { const uid = authStorage.get()?.userUid; if (uid) refreshResults(uid, resultsPage); }}
                className="text-zinc-500 hover:text-zinc-300 transition-colors cursor-pointer"
                title="새로고침"
              >
                <i className={`ri-refresh-line ${resultsLoading ? 'animate-spin' : ''}`}></i>
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b border-zinc-800 bg-zinc-800/50">
                  <th className="text-left px-4 py-3 text-sm font-medium text-zinc-400 w-12">No</th>
                  {isAdmin && <th className="text-left px-4 py-3 text-sm font-medium text-zinc-400">이름</th>}
                  <th className="text-left px-4 py-3 text-sm font-medium text-zinc-400">전략명</th>
                  <th className="text-left px-4 py-3 text-sm font-medium text-zinc-400">종목</th>
                  <th className="text-left px-4 py-3 text-sm font-medium text-zinc-400">기간</th>
                  <th className="text-right px-4 py-3 text-sm font-medium text-zinc-400">거래수</th>
                  <th className="text-right px-4 py-3 text-sm font-medium text-zinc-400">승률</th>
                  <th className="text-right px-4 py-3 text-sm font-medium text-zinc-400">수익률</th>
                  <th className="text-right px-4 py-3 text-sm font-medium text-zinc-400">MDD</th>
                  <th className="text-right px-4 py-3 text-sm font-medium text-zinc-400">샤프</th>
                  <th className="text-left px-4 py-3 text-sm font-medium text-zinc-400">실행일시</th>
                  {!isAdmin && <th className="px-4 py-3 text-sm font-medium text-zinc-400 w-16"></th>}
                </tr>
              </thead>
              <tbody>
                {resultsLoading && results.length === 0 ? (
                  <tr>
                    <td colSpan={isAdmin ? 10 : 11} className="text-center py-16 text-zinc-500">
                      <i className="ri-loader-4-line animate-spin text-3xl block mb-2"></i>
                      불러오는 중...
                    </td>
                  </tr>
                ) : results.length === 0 ? (
                  <tr>
                    <td colSpan={isAdmin ? 10 : 11} className="text-center py-16 text-zinc-500">
                      <i className="ri-file-list-line text-4xl block mb-2"></i>
                      백테스트 결과가 없습니다.
                    </td>
                  </tr>
                ) : (
                  results.map((r, idx) => {
                    const no = resultsTotalCount - (resultsPage - 1) * RESULTS_SIZE - idx;
                    return (
                    <tr
                      key={r.id}
                      onClick={() => handleResultClick(r)}
                      className="border-b border-zinc-800 hover:bg-zinc-800/50 transition-colors cursor-pointer"
                    >
                      <td className="px-4 py-3.5 text-sm text-zinc-500">{no}</td>
                      {isAdmin && <td className="px-4 py-3.5 text-sm text-zinc-300">{r.userName ?? '-'}</td>}
                      <td className="px-4 py-3.5 text-sm font-medium text-zinc-200">{r.strategyTitle ?? '-'}</td>
                      <td className="px-4 py-3.5 text-sm font-medium text-zinc-200">
                        {symbolDisplay(r.symbol).name}
                        {symbolDisplay(r.symbol).code && (
                          <span className="text-zinc-300 ml-1 text-xs font-normal">({symbolDisplay(r.symbol).code})</span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-sm text-zinc-200">
                        {r.periodStart} ~ {r.periodEnd}
                        <span className="text-zinc-400 ml-1">({r.periodDays}일)</span>
                      </td>
                      <td className="px-4 py-3.5 text-sm text-right text-zinc-300">{r.totalTrades}</td>
                      <td className="px-4 py-3.5 text-sm text-right text-teal-400">{Number(r.winRate).toFixed(1)}%</td>
                      <td className={`px-4 py-3.5 text-sm text-right font-medium ${Number(r.returnPct) >= 0 ? 'text-teal-400' : 'text-red-400'}`}>
                        {Number(r.returnPct) >= 0 ? '+' : ''}{Number(r.returnPct).toFixed(2)}%
                      </td>
                      <td className="px-4 py-3.5 text-sm text-right text-red-400">-{Number(r.mddPct).toFixed(2)}%</td>
                      <td className="px-4 py-3.5 text-sm text-right text-zinc-300">
                        {r.sharpe !== null && r.sharpe !== undefined ? Number(r.sharpe).toFixed(3) : '-'}
                      </td>
                      <td className="px-4 py-3.5 text-sm text-zinc-300">{r.createdAt}</td>
                      {!isAdmin && (
                        <td className="px-4 py-3.5 text-right">
                          <button
                            onClick={e => { e.stopPropagation(); setDeleteTarget(r); }}
                            className="text-xs text-red-400 hover:text-red-300 bg-red-500/10 hover:bg-red-500/20 px-3 py-1.5 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                          >
                            제거
                          </button>
                        </td>
                      )}
                    </tr>
                  ); })
                )}
              </tbody>
            </table>
          </div>
          {resultsTotalPage > 1 && (
            <div className="px-6 py-4 border-t border-zinc-800">
              <Pagination
                currentPage={resultsPage}
                totalPages={resultsTotalPage}
                onPageChange={page => { const uid = authStorage.get()?.userUid; if (uid) refreshResults(uid, page); }}
              />
            </div>
          )}
        </div>
      </div>
    </PageLayout>
  );
}
