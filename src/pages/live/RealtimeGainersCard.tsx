import { useCallback, useEffect, useState } from 'react';
import { authStorage } from '../../utils/auth';
import { getUser, userUpdate } from '../../api/userApi';
import {
  categoryLabel, formatTradeValue, formatVolume, getPeriodRanking,
  RANKING_MARKETS, RANKING_METRICS, RANKING_PERIODS,
} from '../../api/symbolApi';
import type { RankingMarket, RankingMetric, RankingPeriod, RankingResult, TradingSession } from '../../types/index';

const REFRESH_MS = 60_000; // 기록은 5분마다 쌓이지만 조회는 DB만 읽어 가벼우므로 1분마다 확인

const signed = (v: number | null | undefined, digits = 2) =>
  v == null ? '-' : `${Number(v) >= 0 ? '+' : ''}${Number(v).toFixed(digits)}%`;
const upDown = (v: number | null | undefined) => (v == null ? 'text-zinc-500' : Number(v) >= 0 ? 'text-rose-400' : 'text-sky-400');

/** 실시간 급상승(기간별 순위, 조회 전용) — 실전투자탭 "추천세션 받기" 아래.
 * 코스피200·코스닥150 전 종목을 장중 5분마다 저장한 기록으로 서버가 계산한다(조회 시 KIS 호출 없음).
 * 켜기/끄기는 누르는 즉시 저장되고, 켠 유저가 있어야 서버가 5분 시세를 수집한다. 세션 생성·주문과 무관. */
export default function RealtimeGainersCard({ sessionList }: { sessionList: TradingSession[] }) {
  const [enabled, setEnabled] = useState<boolean | null>(null); // null = 설정 조회 전
  const [saving, setSaving] = useState(false);
  const [metric, setMetric] = useState<RankingMetric>('CHANGE');
  const [period, setPeriod] = useState<RankingPeriod>(0);
  const [market, setMarket] = useState<RankingMarket>('ALL');
  const [result, setResult] = useState<RankingResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const userUid = authStorage.get()?.userUid;
    if (!userUid) return;
    getUser({ userUid })
      .then((res) => setEnabled(res.data?.enableRealtimeGainers === 1))
      .catch(() => setEnabled(false));
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getPeriodRanking(metric, period, market);
      if (res.status < 400 && res.data) {
        setResult(res.data);
        setError('');
      } else {
        setResult(null);
        setError(res.message || '순위를 불러오지 못했습니다.');
      }
    } catch {
      setError('서버 연결에 실패했습니다.');
    } finally {
      setLoading(false);
    }
  }, [metric, period, market]);

  // 켜져 있으면 즉시 + 1분마다(탭이 보일 때만) 갱신
  useEffect(() => {
    if (!enabled) return;
    load();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') load();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [enabled, load]);

  const handleToggle = async () => {
    const userUid = authStorage.get()?.userUid;
    if (!userUid || saving || enabled === null) return;
    const next = !enabled;
    setSaving(true);
    try {
      const res = await userUpdate({ userUid, enableRealtimeGainers: next ? 1 : 0 });
      if (res.status < 400) {
        setEnabled(next);
        if (!next) { setResult(null); setError(''); }
      } else {
        setError(res.message || '설정 저장에 실패했습니다.');
      }
    } catch {
      setError('서버 연결에 실패했습니다.');
    } finally {
      setSaving(false);
    }
  };

  const items = result?.items ?? [];
  const periodLabel = period === 0 ? '오늘' : '기간';
  const th = (m: RankingMetric | null) =>
    `text-right px-3 py-2 font-medium whitespace-nowrap ${m === metric ? 'text-teal-400' : 'text-zinc-400'}`;
  const pill = (active: boolean) =>
    `px-3 py-1 text-sm font-semibold rounded-md transition-colors cursor-pointer ${active ? 'bg-teal-500 text-white' : 'text-zinc-400 hover:text-zinc-200'}`;

  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6">
      <div className="flex items-center justify-between mb-2">
        <h2 className="text-lg font-semibold text-zinc-200">실시간 급상승</h2>
        <button
          type="button"
          onClick={handleToggle}
          disabled={saving || enabled === null}
          className={`relative w-11 h-6 rounded-full transition-colors cursor-pointer disabled:opacity-50 ${enabled ? 'bg-teal-500' : 'bg-zinc-700'}`}
        >
          <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform ${enabled ? 'translate-x-5' : 'translate-x-0'}`} />
        </button>
      </div>
      <p className="text-xs text-zinc-500 mb-4">
        코스피200·코스닥150 전 종목의 기간별 순위입니다. 장중 5분마다 저장한 시세로 계산하며, 보기 전용이라 세션을 만들거나 주문하지 않습니다.
      </p>

      {!enabled ? (
        <p className="text-sm text-zinc-500">{enabled === null ? '불러오는 중...' : '꺼져 있습니다. 켜면 장중 5분마다 시세를 저장하고 순위를 보여줍니다.'}</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 mb-2">
            <div className="flex bg-zinc-800 rounded-lg p-1 gap-1">
              {RANKING_METRICS.map((m) => (
                <button key={m.value} onClick={() => setMetric(m.value)} className={pill(metric === m.value)}>{m.label}</button>
              ))}
            </div>
            <div className="flex bg-zinc-800 rounded-lg p-1 gap-1">
              {RANKING_PERIODS.map((p) => (
                <button key={p.value} onClick={() => setPeriod(p.value)} className={pill(period === p.value)}>{p.label}</button>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 mb-3">
            <div className="flex bg-zinc-800 rounded-lg p-1 gap-1">
              {RANKING_MARKETS.map((m) => (
                <button key={m.value} onClick={() => setMarket(m.value)} className={pill(market === m.value)}>{m.label}</button>
              ))}
            </div>
            <button
              onClick={load}
              disabled={loading}
              className="px-3 py-1.5 text-sm text-zinc-300 bg-zinc-800 hover:bg-zinc-700 rounded-lg cursor-pointer disabled:opacity-50"
            >
              <i className={`ri-refresh-line ${loading ? 'animate-spin inline-block' : ''}`}></i> 새로고침
            </button>
            {result && (
              <span className="text-xs text-zinc-500">
                기준 {result.date} {result.toTime}
                {result.fromTime && ` (${result.fromTime} → ${result.toTime}, ${result.actualMinutes}분)`}
              </span>
            )}
          </div>

          {result?.shortened && result.period > 0 && (
            <p className="text-xs text-amber-400 mb-2">장 초반이라 기록이 {result.actualMinutes}분치뿐이어서 그만큼만 비교했습니다.</p>
          )}
          {metric === 'SURGE' && result && result.historyDays === 0 && (
            <p className="text-xs text-amber-400 mb-2">거래증가율은 지난 거래일의 같은 시각 기록과 비교하므로, 기록이 하루 이상 쌓인 다음 거래일부터 계산됩니다.</p>
          )}
          {error && <p className="text-sm text-red-400 mb-3">{error}</p>}

          {items.length === 0 ? (
            <p className="text-sm text-zinc-500">{loading ? '불러오는 중...' : '표시할 종목이 없습니다.'}</p>
          ) : (
            <div className="overflow-x-auto max-h-[520px] overflow-y-auto rounded-xl border border-zinc-800">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-zinc-900">
                  <tr className="border-b border-zinc-700">
                    <th className="text-right px-3 py-2 text-zinc-400 font-medium whitespace-nowrap">순위</th>
                    <th className="text-left px-3 py-2 text-zinc-400 font-medium whitespace-nowrap">종목</th>
                    <th className={th(null)}>현재가</th>
                    {period > 0 && <th className={th(null)}>전일대비</th>}
                    <th className={th('CHANGE')}>{period === 0 ? '전일대비' : '기간 등락률'}</th>
                    <th className={th('VOLUME')}>{periodLabel} 거래량</th>
                    <th className={th('TRADE_VALUE')}>{periodLabel} 거래대금</th>
                    <th className={th('SURGE')}>거래증가율</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800">
                  {items.map((g) => {
                    const mySessions = sessionList.filter(s => s.symbol?.split('.')[0] === g.code);
                    return (
                      <tr key={g.symbol} className="hover:bg-zinc-800/40">
                        <td className="px-3 py-2 text-right text-zinc-500">{g.rank}</td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <span className="text-zinc-200">{g.name ?? g.code}</span>
                          <span className="ml-1.5 text-xs text-zinc-500">{g.code}</span>
                          {g.category && <span className="ml-1.5 text-xs text-teal-400">{categoryLabel(g.category)}</span>}
                          {mySessions.map(s => (
                            <span key={s.id} className={`ml-1.5 text-xs ${s.mode === 'LIVE' ? 'text-rose-400' : 'text-sky-400'}`}>
                              {s.mode === 'LIVE' ? '실전' : '모의'}{s.currentPosition === 'LONG' ? ' 보유중' : ''}
                            </span>
                          ))}
                        </td>
                        <td className="px-3 py-2 text-right text-zinc-300">{g.price != null ? Number(g.price).toLocaleString() : '-'}</td>
                        {period > 0 && <td className={`px-3 py-2 text-right ${upDown(g.todayChangePct)}`}>{signed(g.todayChangePct)}</td>}
                        <td className={`px-3 py-2 text-right font-medium ${upDown(g.changePct)}`}>{signed(g.changePct)}</td>
                        <td className="px-3 py-2 text-right text-zinc-300 whitespace-nowrap">{formatVolume(g.volume)}</td>
                        <td className="px-3 py-2 text-right text-zinc-300 whitespace-nowrap">{formatTradeValue(g.tradeValue)}</td>
                        <td className="px-3 py-2 text-right text-zinc-300 whitespace-nowrap">
                          {g.surgePct != null ? `${Number(g.surgePct).toLocaleString()}%` : '-'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <p className="mt-2 text-xs text-zinc-600">
            기간 = 마지막 기록 시각에서 거슬러 올라간 구간(5분 단위). 거래대금은 거래량 × 가격으로 계산한 근사치,
            거래증가율은 지난 거래일(최대 20일) 같은 시각·같은 구간 평균 거래량 대비입니다. 장 시작 전·휴장일엔 직전 거래일 기록이 보입니다.
          </p>
        </>
      )}
    </div>
  );
}
