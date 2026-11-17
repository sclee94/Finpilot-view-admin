import { useCallback, useEffect, useState } from 'react';
import {
  categoryLabel, DEFAULT_FOLLOW_MIN_TRADE_VALUE, FOLLOW_MIN_TRADE_VALUES, FOLLOW_VOL_BASES, formatVolume, formatWon,
  getFollowThrough, getFollowThroughSummary,
} from '../../api/symbolApi';
import type { FollowDetail, FollowHorizon, FollowSummary, FollowVolBasis } from '../../types/index';

const signed = (v: number | null | undefined, digits = 2) =>
  v == null ? '-' : `${Number(v) >= 0 ? '+' : ''}${Number(v).toFixed(digits)}%`;
const upDown = (v: number | null | undefined) => (v == null ? 'text-zinc-500' : Number(v) >= 0 ? 'text-rose-400' : 'text-sky-400');
const pctText = (v: number | null | undefined) => (v == null ? '-' : `${Number(v).toFixed(1)}%`);
const multText = (v: number | null | undefined) => (v == null ? '-' : `${Number(v).toFixed(1)}배`);

const BUCKETS: { value: 'ALL' | 'AM' | 'PM'; label: string }[] = [
  { value: 'ALL', label: '전체' },
  { value: 'AM',  label: '오전 선정(~12:00)' },
  { value: 'PM',  label: '오후 선정(12:00~)' },
];

/** 추적 칸 하나: 선정 시각 대비 수익률 + 주가 유지·거래량 유지(평소 대비 배율) 표시 */
function HorizonCell({ h }: { h: FollowHorizon }) {
  if (h.time == null || h.returnPct == null) return <td className="px-3 py-2 text-center text-zinc-600">-</td>;
  return (
    <td className="px-3 py-2 text-left whitespace-nowrap">
      <div>
        <span className="text-[11px] text-zinc-500 mr-1">주가</span>
        <span className={`font-medium ${upDown(h.returnPct)}`}>{signed(h.returnPct)}</span>
        <span className={`ml-1 text-[11px] ${h.priceUp ? 'text-rose-300' : 'text-zinc-500'}`}>{h.priceUp ? '유지' : '이탈'}</span>
      </div>
      <div className="mt-0.5">
        <span className="text-[11px] text-zinc-500 mr-1">거래량</span>
        <span className={`text-xs ${h.volKept ? 'text-amber-300' : 'text-zinc-400'}`}>평소 {multText(h.volVsBase)}</span>
        {h.volKept != null && (
          <span className={`ml-1 text-[11px] ${h.volKept ? 'text-amber-300' : 'text-zinc-500'}`}>{h.volKept ? '유지' : '이탈'}</span>
        )}
      </div>
    </td>
  );
}

/** 급상승 추적(백테스트탭) — "5분 급상승 종목이 이후에도 계속 올랐나"를 장중 5분 기록으로 확인한다(조회 전용).
 * 선정: 5분 거래대금 하한 통과 종목 중 최근 5분 거래량 등락률 상위 10 → 그중 5분 주가가 오른 종목 → 상승률 상위 5.
 * 추적: +5/10/15/30/60분·장 마감, 거래량 유지 = 그 시점 5분 거래량이 선정 직전 평소(30분 평균)의 keepMultiple배 이상. */
export default function FollowThroughPanel() {
  const [mode, setMode] = useState<'DETAIL' | 'SUMMARY'>('DETAIL');
  const [volBasis, setVolBasis] = useState<FollowVolBasis>('PREV');
  const [minTradeValue, setMinTradeValue] = useState<number>(DEFAULT_FOLLOW_MIN_TRADE_VALUE);
  const [date, setDate] = useState<string | undefined>(undefined);
  const [time, setTime] = useState<string | undefined>(undefined);
  const [detail, setDetail] = useState<FollowDetail | null>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [bucket, setBucket] = useState<'ALL' | 'AM' | 'PM'>('ALL');
  const [summary, setSummary] = useState<FollowSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const loadDetail = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getFollowThrough(volBasis, minTradeValue, date, time);
      if (res.status < 400 && res.data) {
        setDetail(res.data);
        setError('');
      } else {
        setDetail(null);
        setError(res.message || '급상승 추적을 불러오지 못했습니다.');
      }
    } catch {
      setError('서버 연결에 실패했습니다.');
    } finally {
      setLoading(false);
    }
  }, [volBasis, minTradeValue, date, time]);

  const loadSummary = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getFollowThroughSummary(volBasis, minTradeValue, from || undefined, to || undefined);
      if (res.status < 400 && res.data) {
        setSummary(res.data);
        setError('');
        if (!from) setFrom(res.data.from);
        if (!to) setTo(res.data.to);
      } else {
        setSummary(null);
        setError(res.message || '급상승 추적 요약을 불러오지 못했습니다.');
      }
    } catch {
      setError('서버 연결에 실패했습니다.');
    } finally {
      setLoading(false);
    }
  }, [volBasis, minTradeValue, from, to]);

  useEffect(() => {
    if (mode === 'DETAIL') loadDetail();
  }, [mode, loadDetail]);

  // 요약은 기간 계산이 무거울 수 있어 모드 진입·기준 변경 때만 자동 조회, 기간은 "조회" 버튼으로
  useEffect(() => {
    if (mode === 'SUMMARY') loadSummary();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, volBasis, minTradeValue]);

  const pill = (active: boolean) =>
    `px-3 py-1 text-sm font-semibold rounded-md transition-colors cursor-pointer ${active ? 'bg-teal-500 text-white' : 'text-zinc-400 hover:text-zinc-200'}`;
  const selectCls = 'px-3 py-1.5 text-sm bg-zinc-800 border border-zinc-700 text-zinc-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500';

  const horizonLabels = detail?.baseline.map(b => b.label) ?? [];
  const summaryRows = summary?.buckets.find(b => b.bucket === bucket);

  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6">
      <div className="mb-3">
        <h2 className="text-lg font-semibold text-zinc-200">급상승 추적</h2>
        <p className="text-xs text-zinc-500 mt-0.5">
          장중 5분 기록(코스피200·코스닥150)으로 확인합니다. 선정: 5분 거래대금이 하한 이상인 종목 중 최근 5분 거래량 등락률 상위 10 → 그중 5분 주가가 오른 종목 → 상승률 상위 5.
          이후 5분·10분·15분·30분·1시간·장 마감까지 주가가 올라 있는지, 거래량이 평소(선정 직전 30분 평균)의 {detail?.keepMultiple ?? summary?.keepMultiple ?? 2}배 이상 유지됐는지 봅니다.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2 mb-3">
        <div className="flex bg-zinc-800 rounded-lg p-1 gap-1">
          <button onClick={() => setMode('DETAIL')} className={pill(mode === 'DETAIL')}>시각별 상세</button>
          <button onClick={() => setMode('SUMMARY')} className={pill(mode === 'SUMMARY')}>기간 요약</button>
        </div>
        <div className="flex bg-zinc-800 rounded-lg p-1 gap-1">
          {FOLLOW_VOL_BASES.map(v => (
            <button key={v.value} onClick={() => setVolBasis(v.value)} className={pill(volBasis === v.value)}>
              거래량 {v.label}
            </button>
          ))}
        </div>
        <select value={minTradeValue} onChange={e => setMinTradeValue(Number(e.target.value))} className={selectCls}
          title="선정 시 최근 5분 거래대금 하한 — 몇 주 거래로 등락률이 튀는 저유동 종목 제외">
          {FOLLOW_MIN_TRADE_VALUES.map(o => <option key={o.value} value={o.value}>5분 거래대금 {o.label}</option>)}
        </select>
      </div>

      {error && <p className="text-sm text-red-400 mb-3">{error}</p>}

      {mode === 'DETAIL' ? (
        <>
          <div className="flex flex-wrap items-center gap-2 mb-3">
            <select value={detail?.date ?? ''} onChange={e => { setDate(e.target.value); setTime(undefined); }} className={selectCls}>
              {(detail?.dates ?? []).map(d => <option key={d} value={d}>{d}</option>)}
            </select>
            <select value={detail?.time ?? ''} onChange={e => setTime(e.target.value)} className={selectCls}>
              {(detail?.times ?? []).map(t => <option key={t} value={t}>{t} 선정</option>)}
            </select>
            <button onClick={loadDetail} disabled={loading}
              className="px-3 py-1.5 text-sm text-zinc-300 bg-zinc-800 hover:bg-zinc-700 rounded-lg cursor-pointer disabled:opacity-50">
              <i className={`ri-refresh-line ${loading ? 'animate-spin inline-block' : ''}`}></i> 새로고침
            </button>
          </div>
          {volBasis === 'HIST' && detail && detail.historyDays === 0 && (
            <p className="text-xs text-amber-400 mb-2">이 날짜 이전 기록이 없어 "지난 거래일 평균 대비"를 계산할 수 없습니다.</p>
          )}

          <p className="text-xs text-zinc-500 mb-2">
            <span className="text-zinc-300">주가</span> = 선정 시각 가격 대비 그 시점까지의 상승·하락률(0% 초과면 유지) ·{' '}
            <span className="text-amber-300">거래량</span> = 그 시점 5분 거래량이 평소(선정 직전 30분 평균)의 몇 배인지({detail?.keepMultiple ?? 2}배 이상이면 유지) ·{' '}
            선정 기준 등락률은 {volBasis === 'PREV' ? '직전 5분 대비' : '지난 거래일 같은 구간 평균 대비'}
          </p>
          {!detail || detail.picks.length === 0 ? (
            <p className="text-sm text-zinc-500">{loading ? '불러오는 중...' : '이 시각에 선정된 종목이 없습니다.'}</p>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-zinc-800">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-zinc-700 bg-zinc-800/50">
                    <th className="text-left px-3 py-2 text-zinc-400 font-medium whitespace-nowrap">종목</th>
                    <th className="text-right px-3 py-2 text-zinc-400 font-medium whitespace-nowrap">선정 시 5분 주가</th>
                    <th className="text-right px-3 py-2 text-amber-300/80 font-medium whitespace-nowrap">선정 시 5분 거래량</th>
                    <th className="text-right px-3 py-2 text-amber-300/80 font-medium whitespace-nowrap">평소 대비</th>
                    {horizonLabels.map(l => (
                      <th key={l} className="text-left px-3 py-2 text-zinc-400 font-medium whitespace-nowrap">{l} 뒤</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800">
                  {detail.picks.map(p => (
                    <tr key={p.symbol}>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <span className="text-zinc-500 mr-1.5">{p.rank}</span>
                        <span className="text-zinc-200">{p.name ?? p.code}</span>
                        <span className="ml-1.5 text-xs text-zinc-500">{p.code}</span>
                        {p.category && <span className="ml-1.5 text-xs text-teal-400">{categoryLabel(p.category)}</span>}
                        <div className="text-[11px] text-zinc-500 mt-0.5">
                          {Number(p.price).toLocaleString()}원 · 전일 <span className={upDown(p.todayChangePct)}>{signed(p.todayChangePct)}</span>
                        </div>
                      </td>
                      <td className={`px-3 py-2 text-right whitespace-nowrap font-medium ${upDown(p.price5Pct)}`}>{signed(p.price5Pct)}</td>
                      <td className="px-3 py-2 text-right whitespace-nowrap">
                        <div className="text-amber-300">{pctText(p.volRatioPct)} · {p.volRank}위</div>
                        <div className="text-[11px] text-zinc-500 mt-0.5">{formatVolume(p.vol5)} · {formatWon(p.tradeValue5)}</div>
                      </td>
                      <td className="px-3 py-2 text-right whitespace-nowrap">
                        <div className="text-amber-300">{multText(p.volVsBase)}</div>
                        <div className="text-[11px] text-zinc-500 mt-0.5">평소 {formatVolume(p.baseVol5)}</div>
                      </td>
                      {p.horizons.map(h => <HorizonCell key={h.label} h={h} />)}
                    </tr>
                  ))}
                  <tr className="bg-zinc-800/30">
                    <td className="px-3 py-2 text-xs text-zinc-400" colSpan={4}>비교: 같은 시각 전 종목 평균 주가</td>
                    {detail.baseline.map(b => (
                      <td key={b.label} className="px-3 py-2 text-left text-xs">
                        <span className="text-[11px] text-zinc-500 mr-1">주가</span>
                        <span className={upDown(b.avgReturnPct)}>{signed(b.avgReturnPct)}</span>
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 mb-3">
            <input type="date" value={from} onChange={e => setFrom(e.target.value)} className={selectCls} />
            <span className="text-zinc-500">~</span>
            <input type="date" value={to} onChange={e => setTo(e.target.value)} className={selectCls} />
            <button onClick={loadSummary} disabled={loading}
              className="px-3 py-1.5 text-sm text-white bg-teal-500 hover:bg-teal-400 rounded-lg cursor-pointer disabled:opacity-50">
              {loading ? '계산 중...' : '조회'}
            </button>
            <div className="flex bg-zinc-800 rounded-lg p-1 gap-1">
              {BUCKETS.map(b => <button key={b.value} onClick={() => setBucket(b.value)} className={pill(bucket === b.value)}>{b.label}</button>)}
            </div>
          </div>
          {summary && (
            <p className="text-xs text-zinc-500 mb-2">
              {summary.from} ~ {summary.to} 중 기록 있는 {summary.days}일 · 선정 {summaryRows?.selections ?? 0}회(시각)
            </p>
          )}
          {!summaryRows || summaryRows.selections === 0 ? (
            <p className="text-sm text-zinc-500">{loading ? '계산 중...' : '이 기간에 선정된 종목이 없습니다.'}</p>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-zinc-800">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-zinc-700 bg-zinc-800/50">
                    <th className="text-left px-3 py-2 text-zinc-400 font-medium whitespace-nowrap">선정 후</th>
                    <th className="text-right px-3 py-2 text-zinc-400 font-medium whitespace-nowrap">표본</th>
                    <th className="text-right px-3 py-2 text-zinc-400 font-medium whitespace-nowrap">평균 주가 수익률</th>
                    <th className="text-right px-3 py-2 text-zinc-400 font-medium whitespace-nowrap">전 종목 평균 주가(비교)</th>
                    <th className="text-right px-3 py-2 text-zinc-400 font-medium whitespace-nowrap">주가 상승 유지율</th>
                    <th className="text-right px-3 py-2 text-amber-300/80 font-medium whitespace-nowrap">거래량 유지율(평소 {summary?.keepMultiple ?? 2}배↑)</th>
                    <th className="text-right px-3 py-2 text-zinc-400 font-medium whitespace-nowrap">둘 다 유지</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800">
                  {summaryRows.rows.map(r => (
                    <tr key={r.label}>
                      <td className="px-3 py-2 text-zinc-200 whitespace-nowrap">{r.label}</td>
                      <td className="px-3 py-2 text-right text-zinc-400">{r.samples.toLocaleString()}</td>
                      <td className={`px-3 py-2 text-right font-medium ${upDown(r.avgReturnPct)}`}>{signed(r.avgReturnPct, 3)}</td>
                      <td className={`px-3 py-2 text-right ${upDown(r.baselineAvgReturnPct)}`}>{signed(r.baselineAvgReturnPct, 3)}</td>
                      <td className="px-3 py-2 text-right text-zinc-300">{pctText(r.upRatioPct)}</td>
                      <td className="px-3 py-2 text-right text-zinc-300">{pctText(r.volKeptRatioPct)}</td>
                      <td className="px-3 py-2 text-right text-zinc-300">{pctText(r.bothKeptRatioPct)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="mt-2 text-xs text-zinc-600">
            평균 수익률이 "전 종목 평균"보다 높아야 선정 효과가 있다는 뜻입니다(그날 시장 전체 흐름을 뺀 비교).
            상승 유지율 = 선정 시각보다 가격이 높았던 비율, 거래량 유지율 = 그 시점 5분 거래량이 평소(선정 직전 30분 평균)의 {summary?.keepMultiple ?? 2}배 이상이었던 비율.
            세금·수수료는 반영하지 않았습니다.
          </p>
        </>
      )}
    </div>
  );
}
