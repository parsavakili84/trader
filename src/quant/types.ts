export type Venue = "binance" | "bybit";
export type Timeframe = "5m" | "15m" | "1h" | "4h" | "1d";
export type TimeframeProfileId = "swing" | "intraday" | "position";
export type DataMode = "live" | "demo";
export type ViewMode = "simple" | "advanced";

export type MarketRegime =
  | "TRENDING_BULL"
  | "TRENDING_BEAR"
  | "RANGING"
  | "SQUEEZE"
  | "HIGH_VOL_SHOCK";

export type Direction = "BULLISH" | "BEARISH";

export interface OhlcBar {
  time: number; // Unix seconds (bar open UTC)
  closeTime: number; // Unix ms (bar close UTC)
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface HygieneIssue {
  code:
    | "UNCLOSED_CANDLE_DROPPED"
    | "BAD_TICK_REJECTED"
    | "MISSING_BAR_GAP"
    | "STALE_FEED"
    | "INSUFFICIENT_BARS";
  severity: "info" | "warn" | "error";
  message: string;
  barTime?: number;
}

export interface HygieneReport {
  status: "HEALTHY" | "DEGRADED" | "STALE";
  rawCount: number;
  cleanCount: number;
  unclosedDropped: number;
  badTicksRejected: number;
  gapsDetected: number;
  feedAgeSec: number;
  passRatePct: number;
  issues: HygieneIssue[];
  cleanBars: OhlcBar[];
}

export interface FractalPivot {
  index: number;
  confirmedAtIndex: number; // strictly index + rightBars (zero look-ahead)
  time: number;
  confirmedTime: number;
  price: number;
  kind: "HIGH" | "LOW";
}

export interface StructureEvent {
  index: number;
  time: number;
  type: "BOS" | "CHoCH";
  direction: Direction;
  breakLevel: number;
  closePrice: number;
  referencePivotTime: number;
  referencePivotIndex?: number;
  originIndex?: number;
  originPrice?: number;
}

export type ZoneLifecycle = "FRESH" | "RETESTED" | "INVALIDATED";

export interface PriceZone {
  id: string;
  kind: "FVG" | "ORDER_BLOCK";
  direction: Direction;
  startIndex: number;
  startTime: number;
  top: number;
  bottom: number;
  mitigated: boolean;
  mitigatedAtIndex: number | null;
  isStructureLinked?: boolean;
  linkedStructureType?: "BOS" | "CHoCH";
  linkedStructureTime?: number;
  linkedStructureIndex?: number;
  parentOriginPrice?: number;
  lifecycle?: ZoneLifecycle;
  retestedAtIndex?: number | null;
}

export interface VolumeProfileBin {
  priceLow: number;
  priceHigh: number;
  priceMid: number;
  volume: number;
  inValueArea: boolean;
}

export interface VolumeProfile {
  poc: number;
  vah: number;
  val: number;
  totalVolume: number;
  bins: VolumeProfileBin[];
}

export interface RsiDivergence {
  index: number;
  time: number;
  prevIndex: number;
  prevTime: number;
  direction: Direction;
  priceStart: number;
  priceEnd: number;
  rsiStart: number;
  rsiEnd: number;
}

export interface IndicatorSeries {
  ema20: (number | null)[];
  ema50: (number | null)[];
  ema200: (number | null)[];
  rsi14: number[];
  atr14: (number | null)[];
  adx14: number[];
  plusDi: number[];
  minusDi: number[];
  bbUpper: (number | null)[];
  bbMid: (number | null)[];
  bbLower: (number | null)[];
  bbWidth: number[];
  keltnerUpper: (number | null)[];
  keltnerLower: (number | null)[];
  rvol20: number[];
  divergences: RsiDivergence[];
}

export interface RegimeAssessment {
  current: MarketRegime;
  lowLiqChop: boolean;
  barsInRegime: number;
  hysteresisThreshold: number;
  atrZScore: number;
  adx: number;
  rvol: number;
  squeezeActive: boolean;
  series: MarketRegime[];
  compatibilityMatrix: RegimeCompatibilityRow[];
}

export interface RegimeCompatibilityRow {
  strategy: string;
  scores: Record<MarketRegime, "Aligned" | "Caution" | "Avoid">;
  activeRegimeFit: "Aligned" | "Caution" | "Avoid";
}

export interface AlertCard {
  id: string;
  symbol: string;
  timeframe: Timeframe;
  direction: Direction;
  setupName: string;
  timestamp: number;
  confidencePct: number;
  regime: MarketRegime;
  lowLiqChop: boolean;
  entryPrice: number;
  invalidationLevel: number;
  invalidationCondition: string;
  target1R: number;
  target2R: number;
  riskDistancePct: number;
  whyAlert: string[];
  mainRisks: string[];
  termsUsed: string[];
}

export type OutcomeStatus =
  | "WIN_1R"
  | "WIN_2R"
  | "LOSS_INVALIDATED"
  | "EXPIRED_FLAT"
  | "UNFILLED_NO_RETEST"
  | "PENDING"
  | "INCOMPLETE_GAP";

export interface HorizonOutcomeRow {
  alertId: string;
  alertTime: number;
  direction: Direction;
  horizonBars: 4 | 12 | 24;
  predictedProb: number;
  mfeR: number;
  maeR: number;
  resolutionRule: "adverse_first";
  status: OutcomeStatus;
  resolved: boolean;
}

export interface WilsonInterval {
  hits: number;
  n: number;
  rate: number;
  low: number;
  high: number;
}

export interface CalibrationBin {
  label: string;
  minProb: number;
  maxProb: number;
  n: number;
  meanPredicted: number;
  observedHitRate: number;
  wilsonLow: number;
  wilsonHigh: number;
}

export interface ControlLiftSummary {
  alertWilson: WilsonInterval;
  controlWilson: WilsonInterval;
  liftPctPoints: number;
  alertAvgExpectancyR: number;
  controlAvgExpectancyR: number;
  controlSamples: number;
}

export interface DriftFeature {
  feature: string;
  psi: number;
  status: "STABLE" | "MODERATE" | "DRIFT";
  baselineMean: number;
  recentMean: number;
}

export interface GateCheck {
  id: string;
  label: string;
  championValue: string;
  shadowValue: string;
  threshold: string;
  passed: boolean;
}

export interface ResearchAnalytics {
  uniqueAlertsCount: number;
  horizonRowsCount: number;
  excludedPendingOrGapCount: number;
  horizonStats: {
    horizonBars: 4 | 12 | 24;
    wilson: WilsonInterval;
    medianMfeR: number;
    medianMaeR: number;
    win2RRate: number;
  }[];
  outcomes: HorizonOutcomeRow[];
  calibrationBins: CalibrationBin[];
  brierScore: number;
  ece: number;
  controlLift: ControlLiftSummary;
  driftFeatures: DriftFeature[];
  maxPsi: number;
  championVsShadowGates: GateCheck[];
  allGatesPassed: boolean;
}

export interface MlFeatureContribution {
  name: string;
  value: number;
  weight: number;
  impact: number;
}

export interface BearishReversalSignal {
  riskLevel: "LOW" | "ELEVATED" | "HIGH_WARNING";
  scorePct: number;
  triggers: string[];
}

export interface DeepLearningSummary {
  architecture: string;
  hiddenLayers: [number, number];
  epochsTrained: number;
  dlBullishProbPct: number;
  logisticBullishProbPct: number;
  dlOosAccuracyPct: number;
  dlOosBrierScore: number;
  logisticWeightPct: number;
  dlWeightPct: number;
  adaptiveMetaUpdated: boolean;
}

export interface HorizonPricePrediction {
  horizonBars: 4 | 8 | 12;
  bullishProbPct: number;
  bearishProbPct: number;
  expectedMovePct: number;
  predictedPriceLow: number;
  predictedPriceMid: number;
  predictedPriceHigh: number;
  confidenceBandAtr: number;
}

export type RlPolicyAction =
  | "STRONG_BULL"
  | "CAUTIOUS_LONG"
  | "WAIT_PRESERVE"
  | "CAUTIOUS_SHORT"
  | "STRONG_BEAR";

export interface RlPositionSizing {
  recommendedRiskPct: number;
  sizeMultiplier: number;
  sizingTier: "ZERO_CHOP" | "CONSERVATIVE" | "MODERATE" | "AGGRESSIVE";
  volatilityScale: number;
  qAdvantageFactor: number;
}

export interface RlTrailingStop {
  enabled: boolean;
  breakevenTriggerR: number;
  trailActivationR: number;
  trailDistanceAtr: number;
  initialStopPrice: number;
  breakevenTriggerPrice: number;
  trailActivationPrice: number;
  trailedExitsCount: number;
  trailedLockedR: number;
}

export interface RlRewardShapingSummary {
  avgShapedReward: number;
  realizedRUtilityAvg: number;
  mfeEfficiencyPct: number;
  downsideAversionRatio: number;
  avgMaeR?: number;
  maePenaltyDiscountPct?: number;
}

export interface RlPolicySummary {
  recommendedAction: RlPolicyAction;
  stateKey: string;
  qValue: number;
  riskScale: number;
  recommendedSlAtr: number;
  recommendedTpR: number;
  rlCumulativeNetR: number;
  baselineCumulativeNetR: number;
  rlMaxDrawdownR: number;
  baselineMaxDrawdownR: number;
  rlWinRatePct: number;
  rlProfitFactor: number;
  skippedLossesCount: number;
  episodesLearned: number;
  rationaleEn: string;
  rationaleFa: string;
  positionSizing?: RlPositionSizing;
  trailingStop?: RlTrailingStop;
  rewardShaping?: RlRewardShapingSummary;
}

export type AiExperienceTier = "NOVICE" | "APPRENTICE" | "EXPERIENCED" | "VETERAN";

export interface ModelExperienceProfile {
  tier: AiExperienceTier;
  labelEn: string;
  labelFa: string;
  authorityFactor: number; // 0..1
  authorityPct: number; // 0..100
  episodesLearned: number;
  totalBarsTrained: number;
  hasMultiYearPrior: boolean;
  multiYearSamples: number;
  canVote: boolean;
  canVeto: boolean;
}

export type MtfBias = "BULLISH" | "BEARISH" | "NEUTRAL";

export type MtfAlignmentStatus =
  | "ALIGNED_BULL"
  | "ALIGNED_BEAR"
  | "MIXED_CONFLICT"
  | "TRANSITION";

export interface MtfTimeframeReading {
  timeframe: "4h" | "1h" | "15m";
  bias: MtfBias;
  emaTrend: MtfBias;
  structureBias: MtfBias;
  rsi: number;
  close: number;
  barCount: number;
  dataSource: DataMode | "missing";
}

export interface HtfMlContext {
  htfTimeframe: "4h" | "1d";
  trendSign: -1 | 0 | 1;
  trendStrength: number; // 0..1
  rsiNorm: number; // -1..1
  alignedWithStructure: boolean;
}

export interface MtfAlignmentSummary {
  readings: MtfTimeframeReading[];
  alignmentScore: number; // -100..+100
  status: MtfAlignmentStatus;
  dominantDirection: Direction | "NEUTRAL";
  alignedCount: number;
  labelEn: string;
  labelFa: string;
  noteEn: string;
  noteFa: string;
  htfMlContext: HtfMlContext | null;
}

export interface MlDirectionalForecast {
  modelName: string;
  horizonBars: number;
  trainingSamples: number;
  oosSamples: number;
  oosAccuracyPct: number;
  oosBrierScore: number;
  bullishProbPct: number;
  bearishProbPct: number;
  signal: "BULLISH_ENTRY_WATCH" | "BEARISH_REVERSAL_ALERT" | "NEUTRAL_WAIT";
  entryZoneLow: number;
  entryZoneHigh: number;
  bearishReversal: BearishReversalSignal;
  topDrivers: MlFeatureContribution[];
  skillValidated: boolean;
  validationTier?: "VALIDATED" | "MARGINAL_EDGE" | "UNVALIDATED";
  effectiveVoteWeightPct?: number;
  guardrailReason?: string;
  deepLearning: DeepLearningSummary;
  predictions: HorizonPricePrediction[];
  reinforcementLearning: RlPolicySummary;
  experience?: ModelExperienceProfile;
  multiYearActive?: boolean;
  multiYearSamples?: number;
  multiYearOosSamples?: number;
  multiYearOosAccuracyPct?: number;
  multiYearOosBrierScore?: number;
  multiYearBullishProbPct?: number;
  multiYearWeightPct?: number;
  regimeConditioned?: boolean;
  regimePriorShiftPct?: number;
  htfContextApplied?: boolean;
  htfContextShiftPct?: number;
  macroContextApplied?: boolean;
}

export interface PersistedMultiYearMlModel {
  weights: number[];
  bias: number;
  means: number[];
  stds: number[];
  sampleCount: number;
  oosSamples: number;
  oosAccuracyPct: number;
  oosBrierScore: number;
  trainedAtUtc: string;
}

export type WorkspaceTab = "overview" | "aat" | "fvg" | "mirza" | "arena" | "ai_history" | "smc_macro" | "research" | "admin";

export interface UsdMacroEvent {
  id: string;
  title: string;
  category: "CPI" | "NFP" | "FOMC" | "PCE" | "FED_SPEECH" | "MANUAL";
  timestampUtc: string;
  impact: "HIGH" | "MEDIUM";
  source: "LIVE_FEED" | "CALENDAR_ESTIMATE" | "MANUAL_TEST";
}

export interface BlackoutWindowState {
  inCautionWindow: boolean;
  windowMinutes: number;
  activeEvent: UsdMacroEvent | null;
  minutesToEvent: number | null;
  upcomingEvents: UsdMacroEvent[];
  sourceLabel: string;
}

export type MacroDivergenceState =
  | "ALIGNED_TAILWIND"
  | "MACRO_HEADWIND"
  | "SAFE_HAVEN_DIVERGENCE"
  | "NEUTRAL";

export interface MacroDivergenceAssessment {
  state: MacroDivergenceState;
  goldReturnPct: number;
  dxyChangePct: number | null;
  us10yChangePct: number | null;
  rationaleEn: string;
  rationaleFa: string;
}

export interface GoldMacroDriver {
  id: "DXY" | "US10Y" | "VIX" | "SILVER";
  name: string;
  ticker: string;
  price: number;
  changePct: number;
  goldImpact: "BULLISH_GOLD" | "BEARISH_GOLD" | "NEUTRAL";
  rationale: string;
  updatedAtUtc?: string;
}

export interface GoldNewsItem {
  title: string;
  source: string;
  publishedAt: string;
  link: string;
  tone: "BULLISH_GOLD" | "BEARISH_GOLD" | "NEUTRAL";
}

export interface GoldKalmanSeries {
  dates: string[];
  goldCloses: number[];
  dxyCloses: number[];
  us10yCloses: number[];
}

export interface GoldMacroSnapshot {
  fetchedAtUtc: string;
  dataSource: "live" | "demo";
  overallBias: "SUPPORTIVE_GOLD" | "HEADWIND_BEARISH" | "MIXED_NEUTRAL";
  biasScore: number; // -100 to +100
  goldSilverRatio: number | null;
  drivers: GoldMacroDriver[];
  news: GoldNewsItem[];
  upcomingEvents?: UsdMacroEvent[];
  kalmanSeries?: GoldKalmanSeries;
  summary: string;
}

export interface TradingSessionInfo {
  session: "NY_LONDON_OVERLAP" | "NEW_YORK" | "LONDON" | "ASIA";
  priority: "PRIORITY_1" | "PRIORITY_2" | "NOT_RECOMMENDED";
  utcHour: number;
  noteEn: string;
  noteFa: string;
}

export interface IfvgZone {
  id: string;
  originalDirection: Direction;
  invertedDirection: Direction;
  upper: number;
  lower: number;
  createdTime: number;
  invertedTime: number;
  retested: boolean;
  retestTime: number | null;
  rejectionConfirmed: boolean;
  htfContextAligned: boolean;
  structuralSl: number;
  target1_5R: number;
  target2R: number;
  status: "ACTIVE_IFVG_WAIT" | "RETEST_SIGNAL" | "EXPIRED";
}

export interface MirzaSmcSetup {
  active: boolean;
  direction: Direction;
  poiUpper: number;
  poiLower: number;
  thirdCandleRulePassed: boolean;
  candlesSinceOb: number;
  pointC: number;
  chochLevel: number;
  chochBroken: boolean;
  pointX: number | null;
  idmLevel: number | null;
  idmSwept: boolean;
  mode: "X_CHOCH_SWEEP" | "STANDARD_IDM";
  singleCandleRule: "SINGLE_OB_DIRECT" | "MULTI_OB_NEED_SINGLE_CANDLE";
  singleCandleConfirmed: boolean;
  gannBoxFilteredOutCount: number;
  entryLevel: number;
  stage1StopLoss: number;
  stage2SafeStopLoss: number;
  stopAdjustedByHalfRule: boolean;
  target1_5R: number;
  target2R: number;
  target3R: number;
  checklistSteps: Array<{
    step: string;
    labelEn: string;
    labelFa: string;
    passed: boolean;
  }>;
}

export interface SmcPlaybookSnapshot {
  session: TradingSessionInfo;
  mirzaOb: MirzaSmcSetup;
  ifvgZones: IfvgZone[];
  activeIfvgSignal: IfvgZone | null;
}

export interface GoldLiquidityLevels {
  referenceDateUtc: string;
  pdh: number | null;
  pdl: number | null;
  asiaHigh: number | null;
  asiaLow: number | null;
  londonHigh: number | null;
  londonLow: number | null;
  asiaHighSwept: boolean;
  asiaLowSwept: boolean;
  pdhSwept: boolean;
  pdlSwept: boolean;
  nearestRound50Below: number;
  nearestRound50Above: number;
  nearestRound100Below: number;
  nearestRound100Above: number;
  sessionNote: string;
  sweepNotesEn: string[];
  sweepNotesFa: string[];
}

export type ConfluenceTier = "TIER_1_HIGH" | "TIER_2_MODERATE" | "WATCHLIST" | "NO_ALERT";

export interface PillarBreakdown {
  id: "MIRZA_OB" | "IFVG" | "ML_BEARISH" | "MACRO_NEWS";
  labelEn: string;
  labelFa: string;
  direction: Direction | "NEUTRAL";
  score: number; // -25 to +25
  maxScore: number;
  statusTextEn: string;
  statusTextFa: string;
}

export interface StructureLinkedFvgAlert {
  zoneId: string;
  direction: Direction;
  parentType: "BOS" | "CHoCH";
  parentTime: number;
  zoneLow: number;
  zoneHigh: number;
  lifecycle: "FRESH" | "RETESTED";
  invalidationLevel: number;
  invalidationConditionEn: string;
  invalidationConditionFa: string;
}

export interface ConfluenceVerdict {
  direction: Direction | "NEUTRAL";
  tier: ConfluenceTier;
  baseTierBeforeNews: ConfluenceTier;
  downgradedByNews: boolean;
  score: number; // 0 to 100
  pillars: PillarBreakdown[];
  supportingFactorsEn: string[];
  supportingFactorsFa: string[];
  conflictsEn: string[];
  conflictsFa: string[];
  zoneLow: number;
  zoneHigh: number;
  invalidationLevel: number;
  invalidationConditionEn: string;
  invalidationConditionFa: string;
  target1_5R: number;
  target2R: number;
  target3R: number;
  macroDivergence: MacroDivergenceAssessment;
  blackout: BlackoutWindowState;
  structureLinkedFvgAlert?: StructureLinkedFvgAlert | null;
  weekendGapRisk?: boolean;
}

export interface FeedHealthItem {
  id: string;
  label: string;
  status: "LIVE" | "BACKUP_24_7" | "CACHED" | "STALE" | "OFFLINE" | "DEMO";
  lastTimestampUtc: string;
  detail: string;
}

export type AuditHorizonBars = 12 | 24 | 48;

export interface AuditedSignalRow {
  id: string;
  barIndex: number;
  barTime: number;
  sourceEngine: "CONFLUENCE" | "MIRZA_OB" | "IFVG";
  tier: ConfluenceTier;
  direction: Direction;
  entryPrice: number;
  invalidationLevel: number;
  target2R: number;
  atrAtEntry: number;
  horizonBars: AuditHorizonBars;
  status: OutcomeStatus;
  resolved: boolean;
  mfePrice: number;
  maePrice: number;
  mfePct: number;
  maePct: number;
  mfeAtr: number;
  maeAtr: number;
  mfeR: number;
  maeR: number;
  netR: number; // conservative friction-adjusted R outcome
}

export interface AuditHorizonSummary {
  horizonBars: AuditHorizonBars;
  totalSignals: number;
  resolvedCount: number;
  pendingOrGapCount: number;
  winsCount: number;
  lossesCount: number;
  precisionWilson: WilsonInterval;
  falsePositiveRate: number;
  avgNetR: number;
  medianMfePct: number;
  medianMaePct: number;
  medianMfeAtr: number;
  medianMaeAtr: number;
  lowSampleWarning: boolean;
}

export interface SignalAuditSummary {
  spreadUsd: number;
  totalUniqueSignals: number;
  horizons: AuditHorizonSummary[];
  rows: AuditedSignalRow[];
}

export interface JournalEntry {
  id: string;
  symbol: string;
  timeframe: Timeframe;
  signalTimeSec: number;
  sourceEngine: "CONFLUENCE" | "MIRZA_OB" | "IFVG";
  tier: ConfluenceTier;
  direction: Direction;
  score: number;
  regime: MarketRegime;
  entryPrice: number;
  invalidationLevel: number;
  target1_5R: number;
  target2R: number;
  supportingSummary: string;
  conflictSummary: string;
  outcomeStatus: OutcomeStatus;
  netR: number | null;
  mfeR: number | null;
  maeR: number | null;
  recordedAtUtc: string;
}

export interface NotificationSettings {
  minTier: "TIER_1_ONLY" | "TIER_1_AND_2";
  bearishReversalOverride: boolean;
  sessionFilter: "LONDON_NY_ONLY" | "ALL_HOURS";
  cooldownMinutes: number;
}

export type QuantAssetClass = "GOLD" | "FOREX" | "CRYPTO";

export interface CryptoMicrostructurePayload {
  symbol: string;
  source: "live_binance_futures" | "derived_proxy";
  fetchedAtUtc: string;
  fundingRate8h: number;
  fundingHistory: number[];
  openInterestUsdSeries: number[];
  perpCvdNorm: number;
  spotCvdNorm: number;
  basisPct: number;
}

export interface ForexOuModelResult {
  halfLifeBars: number;
  beta: number;
  theta: number;
  zScore: number;
  meanRevertingValid: boolean;
  regimeState: "MEAN_REVERTING" | "TRENDING_UNSUITABLE";
  signalScore: number; // -1..+1
  harRvDailyPct: number;
  harRvWeeklyPct: number;
  harRvMonthlyPct: number;
  harRvForecastAnnualPct: number;
  volRegime: "COMPRESSED" | "NORMAL" | "EXPANDED";
  sessionWindow: "LONDON_NY_OVERLAP" | "LONDON" | "NEW_YORK" | "ASIA_RANGE";
}

export interface GoldKalmanResult {
  kalmanZ: number;
  betaIntercept: number;
  betaRates: number;
  betaDxy: number;
  fairValuePrice: number;
  fairValueDiffPct: number;
  macroRegime: "MACRO_RATES_ANCHORED" | "CORRELATION_BREAKDOWN";
  signalScore: number; // -1..+1
  goldSilverRatio: number | null;
  observationsUsed: number;
  dataSource: "live_macro_series" | "synthetic_proxy";
}

export interface CryptoQuantResult {
  mom14Z: number;
  mom45Z: number;
  ctaTrendScore: number; // -1..+1
  fundingRate8hPct: number;
  fundingAprPct: number;
  fundingZ: number;
  oiChangePct: number;
  oiZ: number;
  perpCvdNorm: number;
  spotCvdNorm: number;
  spotVsPerpDivergence: number;
  basisPct: number;
  squeezeRisk: "NONE" | "LONG_SQUEEZE_RISK" | "SHORT_SQUEEZE_RISK";
  microSource: "live_binance_futures" | "derived_proxy";
  signalScore: number; // -1..+1
}

export interface CrossAssetRiskMetrics {
  annualizedVolPct: number;
  targetAnnualVolPct: number;
  volParityWeight: number; // e.g. 0.25x..2.0x multiplier
  cvar95BarPct: number; // 95% Expected Shortfall per bar (%)
  excessKurtosis: number;
  varianceRatio: number; // q=5 Lo-MacKinlay proxy
  stationarityState: "PERSISTENT_TREND" | "MEAN_REVERTING" | "RANDOM_WALK";
  drawdownFromPeakPct: number;
  circuitBreakerState: "NORMAL" | "HALF_SIZE" | "PAUSED";
  tripleBarrierWinRatePct: number;
  tripleBarrierSamples: number;
  fractionalKellyPct: number; // 25% Kelly (%)
}

export interface MultiAssetQuantSummary {
  assetClass: QuantAssetClass;
  compositeBias: "BULLISH" | "BEARISH" | "NEUTRAL";
  compositeScore: number; // -100..+100
  forex?: ForexOuModelResult;
  gold?: GoldKalmanResult;
  crypto?: CryptoQuantResult;
  risk: CrossAssetRiskMetrics;
}

export interface AnalysisSnapshot {
  symbol: string;
  timeframe: Timeframe;
  venueUsed: string;
  dataSource: DataMode;
  weekendFallback: boolean;
  weekendNotice: string | null;
  fallbackReason: string | null;
  scannedAtUtc: string;
  hygiene: HygieneReport;
  bars: OhlcBar[];
  indicators: IndicatorSeries;
  pivots: FractalPivot[];
  structureEvents: StructureEvent[];
  zones: PriceZone[];
  volumeProfile: VolumeProfile;
  regime: RegimeAssessment;
  alerts: AlertCard[];
  research: ResearchAnalytics;
  mlForecast: MlDirectionalForecast;
  smcPlaybook: SmcPlaybookSnapshot;
  liquidity: GoldLiquidityLevels;
  feedHealth: FeedHealthItem[];
  multiAssetQuant?: MultiAssetQuantSummary;
}

export interface UserConfig {
  wizardCompleted: boolean;
  watchlistPreset: "gold_focus" | "crypto_majors" | "custom";
  symbols: string[];
  primaryVenue: Venue;
  timeframeProfile: TimeframeProfileId;
  scanIntervalSec: number;
  preferredMode: DataMode;
}

export interface BriefingResult {
  source: "gemini" | "template";
  model: string;
  generatedAtUtc: string;
  summary: string;
  contradictions: string[];
  keyRisks: string[];
  checklist: string[];
  notice?: string;
}

export interface HistoricalSummaryMetrics {
  rlNetR: number;
  baselineNetR: number;
  rlMaxDdR: number;
  baselineMaxDdR: number;
  winRatePct: number;
  profitFactor: number;
  skippedLosses: number;
  avgMaeR: number;
  oosAccuracyPct: number;
  oosBrierScore: number;
}

export interface HistoricalTrainingRunRecord {
  id: string;
  symbol: string;
  status: "COMPLETED";
  timeframes: string[];
  earliestBarUtc: string;
  latestBarUtc: string;
  totalBarsTrained: number;
  episodesAdded: number;
  totalEpisodes: number;
  rlCumulativeNetR: number;
  baselineCumulativeNetR: number;
  rlMaxDrawdownR: number;
  oosAccuracyPct: number;
  oosBrierScore: number;
  avgMaeR: number;
  dataSource: string;
  createdAtUtc: string;
  persistedToCloud?: boolean;
}

export interface HistoricalTrainingProgress {
  running: boolean;
  percent: number;
  stageIndex: number;
  totalStages: number;
  activeTimeframe: "1d" | "4h" | "1h" | null;
  stageLabelEn: string;
  stageLabelFa: string;
  barsProcessedSoFar: number;
  episodesAddedSoFar: number;
  earliestSeenUtc: string;
  latestSeenUtc: string;
  error: string | null;
}

