# Learning Architecture & Model Governance

## Models (CPU-Only, Render 512MB RAM Safe)

- **Primary Neural Network**: Compact 3-head MLP `[20 -> 32 -> 16]` (ReLU, AdamW, L2 regularization) predicting direction probabilities (`DOWN`/`NEUTRAL`/`UP`), expected return, and volatility/risk.
- **Linear Baseline**: Online SGD classifier/regressor (`partial_fit`) used as a transparent benchmark for champion/challenger gating.
- **Contextual Bandit**: Diagonal LinUCB over approved spot strategies.
- **Arena Deep RL Encoder**: Strictly causal rolling 160-bar volume profile window in `src/quant/arenaFeatureEncoder.ts` (zero look-ahead leakage). Note: `src/quant/arenaNeuralNet.ts` uses 1-step TD advantage over Prioritized Experience Replay (PER), documented honestly.

## Anti-Leakage & Training Discipline

1. **Historical Bootstrap**: Runs strictly on `REAL_EXCHANGE` closed candles with the final 24 bars held strictly out-of-sample (OOS) for validation metrics (`directionalAccuracyPct`, `brierScore`, `meanAbsError`).
2. **Model Provenance**: Every trained checkpoint records `AatModelProvenance` (data source, classifications, symbols, timeframe, train time bounds, feature schema version, hyperparameters, and OOS validation metrics).
3. **Deduplicated Delayed Online Learning**: Predictions only resolve strictly after their horizon closes. `trainedPredictionIds` guarantees no resolved prediction is ever re-trained more than once across restarts or retries.
4. **Drift Governance**: When feature return Population Stability Index (`driftPsi`) reaches `>= 0.45`, online weight updates automatically pause (`learningDegraded = true`) with a visible UI alert until distribution stabilizes.
5. **Champion/Challenger & Rollback**: Promotions require out-of-sample evidence against the SGD baseline; operators can roll back to the previous champion checkpoint at any time.
