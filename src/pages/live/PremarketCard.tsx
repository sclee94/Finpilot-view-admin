import { useCallback, useEffect, useState } from 'react';
import { getSymbolName } from '../../constants/symbolNames';
import { recommendStrengthInfo } from '../../api/symbolApi';
import {
  getPremarketConfig, getPremarketOrders, getPremarketRounds, pctFrom, PREMARKET_STATUS_LABEL, roundName, updatePremarketConfig,
} from '../../api/premarketApi';
import type { PremarketOrder, PremarketRounds } from '../../types/index';

const signed = (v: number | null) => (v == null ? '-' : `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`);
const upDown = (v: number | null) => (v == null ? 'text-zinc-500' : v >= 0 ? 'text-rose-400' : 'text-sky-400');
const won = (v: number | null | undefined) => (v == null ? '-' : Number(v).toLocaleString('ko-KR'));

const RATIO_FIELDS = [
  { key: 'ratioMedium', label: '중' },
  { key: 'ratioStrong', label: '강' },
  { key: 'ratioVeryStrong', label: '매우강' },
] as const;
type RatioKey = typeof RATIO_FIELDS[number]['key'];
// 2026-11-29: 중(MEDIUM)은 예약 대상에서 제외 — 값은 서버 호환용으로 그대로 보내고 화면에서만 숨긴다
const SHOWN_FIELDS = RATIO_FIELDS.filter(f => f.key !== 'ratioMedium');

/** 장전 시간외 매수(2026-11-27) — 실전투자탭 "추천세션 받기" 아래.
 * 아침 브리핑 상승 추천 중 강·매우강을 전일 종가(장전 시간외 08:30~08:40)로 사서 09:00 시가에 판다.
 * 실전 계좌 전용(예약주문 API에 모의투자용이 없음). 10시·종가는 "들고 갔다면" 비교용 기록만. */
export default function PremarketCard() {
  const [loaded, setLoaded] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [savedEnabled, setSavedEnabled] = useState(false);
  const [hasLiveKey, setHasLiveKey] = useState(true);
  const [ratios, setRatios] = useState<Record<RatioKey, string>>({ ratioMedium: '10', ratioStrong: '15', ratioVeryStrong: '20' });
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [orders, setOrders] = useState<PremarketOrder[] | null | 'error'>(null);
  const [rounds, setRounds] = useState<PremarketRounds | null>(null);

  const loadOrders = useCallback(() => {
    getPremarketOrders(14)
      .then((res) => setOrders(res.status < 400 ? (res.data ?? []) : 'error'))
      .catch(() => setOrders('error'));
    getPremarketRounds()
      .then((res) => setRounds(res.status < 400 && res.data ? res.data : null))
      .catch(() => setRounds(null));
  }, []);

  useEffect(() => {
    getPremarketConfig().then((res) => {
      if (res.status < 400 && res.data) {
        setEnabled(res.data.enabled === 1);
        setSavedEnabled(res.data.enabled === 1);
        setHasLiveKey(res.data.hasLiveKey !== false);
        setRatios({
          ratioMedium: String(Number(res.data.ratioMedium)),
          ratioStrong: String(Number(res.data.ratioStrong)),
          ratioVeryStrong: String(Number(res.data.ratioVeryStrong)),
        });
      }
    }).catch(() => {}).finally(() => setLoaded(true));
    loadOrders();
  }, [loadOrders]);

  const ratioInvalid = SHOWN_FIELDS.some(f => {
    const s = ratios[f.key].trim();
    const v = Number(s);
    return s === '' || Number.isNaN(v) || v < 0 || v > 50;
  });

  const handleSave = async () => {
    if (ratioInvalid) {
      setMsg({ type: 'error', text: '비율은 0~50% 사이로 입력해주세요.' });
      return;
    }
    setSaving(true);
    setMsg(null);
    try {
      const res = await updatePremarketConfig({
        enabled: enabled ? 1 : 0,
        ratioMedium: Number(ratios.ratioMedium),
        ratioStrong: Number(ratios.ratioStrong),
        ratioVeryStrong: Number(ratios.ratioVeryStrong),
      });
      if (res.status < 400) {
        setSavedEnabled(enabled);
        setMsg({ type: 'success', text: res.message || '저장되었습니다.' });
      } else {
        setMsg({ type: 'error', text: res.message || '저장에 실패했습니다.' });
      }
    } catch {
      setMsg({ type: 'error', text: '서버 연결에 실패했습니다.' });
    } finally {
      setSaving(false);
    }
  };

  const list = Array.isArray(orders) ? orders : [];
  const filled = list.filter(o => o.filledQty > 0);
  const sold = filled.filter(o => o.sellPrice != null && o.prevClose != null);
  const avgRealized = sold.length
    ? sold.reduce((a, o) => a + (pctFrom(o.prevClose, o.sellPrice) ?? 0), 0) / sold.length : null;
  const submitted = list.filter(o => !['ORDER_FAILED', 'PLANNED', 'RESERVED', 'ORDERED'].includes(o.status));

  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6">
      <div className="flex items-center justify-between mb-2">
        <h2 className="text-lg font-semibold text-zinc-200">
          장전 시간외 매수 <span className="ml-1 text-xs font-normal text-rose-400">실전 전용</span>
        </h2>
      </div>
      <p className="text-xs text-zinc-500 mb-1">
        아침 브리핑의 상승 추천 중 <span className="text-zinc-300">강·매우강</span> 종목을 전일 종가로 장전 시간외(08:30~08:40)에 사서,
        체결된 수량은 <span className="text-zinc-300">09:00 시가에 바로 팝니다</span>. 07:30 전에 추천이 오면 예약주문, 늦으면 08:20에 주문합니다.
      </p>
      <p className="text-xs text-zinc-500 mb-1">
        추천은 전날 저녁·02시·07시에 다시 점검됩니다. 재점검 결과가 <span className="text-zinc-300">매우강이면 같은 비율로 1번 추가 예약</span>하고,
        매수 금지나 중·약으로 내려가면 그 종목 예약을 취소합니다.
      </p>
      <p className="text-xs text-zinc-500 mb-4">
        전일 종가에 팔려는 물량이 있어야 체결돼서 주문해도 안 사질 수 있습니다. 10시·종가 가격은 "들고 갔다면" 비교용으로 기록만 합니다.
      </p>

      {!loaded ? (
        <p className="text-sm text-zinc-500">불러오는 중...</p>
      ) : (
        <>
          <div className="flex items-center justify-between py-2">
            <span className="text-sm text-zinc-300">사용</span>
            <button
              type="button"
              disabled={!hasLiveKey && !enabled}
              onClick={() => setEnabled(v => !v)}
              className={`relative w-11 h-6 rounded-full transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${enabled ? 'bg-teal-500' : 'bg-zinc-700'}`}
            >
              <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform ${enabled ? 'translate-x-5' : 'translate-x-0'}`} />
            </button>
          </div>
          {!hasLiveKey && (
            <p className="text-xs text-amber-400 mb-2">실전투자 KIS 키와 계좌를 먼저 등록해야 켤 수 있습니다.</p>
          )}

          <p className="text-sm text-zinc-400 mt-3 mb-2 font-medium">종목당 매수 금액 <span className="text-xs text-zinc-500">(주문가능현금 대비 %, 0이면 그 강도는 사지 않음)</span></p>
          <div className="grid grid-cols-3 gap-3">
            {SHOWN_FIELDS.map(f => (
              <label key={f.key} className="block">
                <span className="text-xs text-zinc-500">{f.label}</span>
                <div className="mt-1 flex items-center bg-zinc-800 border border-zinc-700 rounded-xl px-3 focus-within:ring-2 focus-within:ring-teal-500">
                  <input
                    type="number" min={0} max={50} step={0.5} inputMode="decimal"
                    value={ratios[f.key]}
                    onChange={(e) => setRatios(r => ({ ...r, [f.key]: e.target.value }))}
                    className="w-full py-2 bg-transparent text-sm text-zinc-200 focus:outline-none"
                  />
                  <span className="text-sm text-zinc-500">%</span>
                </div>
              </label>
            ))}
          </div>
          <p className="text-xs text-zinc-500 mt-2">추천 종목이 많아 합계가 주문가능현금을 넘으면 매우강 → 강 순서로 채우고 나머지는 사지 않습니다.</p>

          {msg && <p className={`mt-3 text-sm ${msg.type === 'success' ? 'text-teal-400' : 'text-red-400'}`}>{msg.text}</p>}

          <button
            onClick={handleSave}
            disabled={saving}
            className="mt-4 flex items-center gap-2 px-6 py-3 rounded-xl text-base font-semibold bg-teal-500 hover:bg-teal-400 text-white cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            {saving
              ? <><i className="ri-loader-4-line animate-spin text-lg"></i>저장 중...</>
              : <><i className="ri-save-line text-lg"></i>장전 매수 설정 저장</>}
          </button>
          {!savedEnabled && list.length === 0 && (
            <p className="mt-2 text-xs text-zinc-500">현재 꺼져 있습니다.</p>
          )}
        </>
      )}

      {/* 추천 회차(2026-11-29) */}
      {rounds && rounds.symbols.length > 0 && (
        <div className="mt-6">
          <p className="text-sm font-medium text-zinc-300 mb-2">
            추천 회차 <span className="text-xs font-normal text-zinc-500">· 거래일 {rounds.tradeDate.slice(5)}</span>
          </p>
          <ul className="space-y-1 text-xs">
            {rounds.symbols.map(r => (
              <li key={r.symbol} className="flex flex-wrap gap-x-2">
                <span className="text-zinc-300">{getSymbolName(r.symbol)}</span>
                <span className={r.latest.direction === 'DOWN' ? 'text-sky-400' : 'text-zinc-400'}>{r.summary || '-'}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* 최근 기록 */}
      <div className="mt-6">
        <div className="flex items-center justify-between mb-2">
          <p className="text-sm font-medium text-zinc-300">최근 14일 기록</p>
          <button onClick={loadOrders} className="text-xs text-zinc-500 hover:text-zinc-300 cursor-pointer">
            <i className="ri-refresh-line"></i> 새로고침
          </button>
        </div>
        {orders === null ? (
          <p className="text-sm text-zinc-500">불러오는 중...</p>
        ) : orders === 'error' ? (
          <p className="text-sm text-red-400">기록을 불러오지 못했습니다.</p>
        ) : list.length === 0 ? (
          <p className="text-sm text-zinc-500">아직 기록이 없습니다.</p>
        ) : (
          <>
            <p className="text-xs text-zinc-500 mb-2">
              체결 {filled.length}/{submitted.length}건
              {avgRealized != null && <> · 시가 매도 평균 <span className={upDown(avgRealized)}>{signed(avgRealized)}</span> (세금·수수료 약 0.26% 전)</>}
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-xs whitespace-nowrap">
                <thead>
                  <tr className="text-zinc-500 border-b border-zinc-800">
                    <th className="text-left py-2 pr-3 font-medium">날짜</th>
                    <th className="text-left py-2 pr-3 font-medium">종목</th>
                    <th className="text-left py-2 pr-3 font-medium">강도</th>
                    <th className="text-right py-2 pr-3 font-medium">체결/주문</th>
                    <th className="text-right py-2 pr-3 font-medium">매수가</th>
                    <th className="text-right py-2 pr-3 font-medium">시가 매도</th>
                    <th className="text-right py-2 pr-3 font-medium">10시였다면</th>
                    <th className="text-right py-2 pr-3 font-medium">종가였다면</th>
                    <th className="text-left py-2 font-medium">상태</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map(o => {
                    const sellPct = pctFrom(o.prevClose, o.sellPrice ?? o.openPrice);
                    const p10 = pctFrom(o.prevClose, o.price1000);
                    const pC = pctFrom(o.prevClose, o.priceClose);
                    return (
                      <tr key={o.id} className="border-b border-zinc-800/60 text-zinc-300">
                        <td className="py-2 pr-3 text-zinc-500">{o.tradeDate.slice(5)}</td>
                        <td className="py-2 pr-3">
                          {o.symbolName ?? getSymbolName(o.symbol)}
                          {o.roundLabel && <span className="block text-[11px] text-zinc-600">{roundName(o.roundLabel)} 예약</span>}
                        </td>
                        <td className="py-2 pr-3 text-amber-400">
                          {recommendStrengthInfo(o.strength).label}
                          {o.leg === 2 && <span className="ml-1 rounded bg-amber-500/15 px-1 text-[10px] text-amber-300">추가</span>}
                        </td>
                        <td className="py-2 pr-3 text-right">{o.filledQty}/{o.orderQty}</td>
                        <td className="py-2 pr-3 text-right">{won(o.prevClose)}</td>
                        <td className={`py-2 pr-3 text-right ${upDown(sellPct)}`} title={o.sellPrice == null ? '체결이 없어 시가 기준 참고값' : undefined}>
                          {signed(sellPct)}{o.sellPrice == null && sellPct != null ? '*' : ''}
                        </td>
                        <td className={`py-2 pr-3 text-right ${upDown(p10)}`}>{signed(p10)}</td>
                        <td className={`py-2 pr-3 text-right ${upDown(pC)}`}>{signed(pC)}</td>
                        <td className={`py-2 ${['ORDER_FAILED', 'SELL_FAILED', 'SELL_UNCONFIRMED'].includes(o.status) ? 'text-red-400' : 'text-zinc-400'}`} title={o.note ?? undefined}>
                          {PREMARKET_STATUS_LABEL[o.status] ?? o.status}
                          {o.note && o.status !== 'SOLD' && (
                            <span className="block max-w-xs whitespace-normal text-[11px] text-zinc-600">{o.note}</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-xs text-zinc-600">수익률은 매수가(전일 종가) 기준. * = 체결이 없어 시가로 계산한 참고값</p>
          </>
        )}
      </div>
    </div>
  );
}
