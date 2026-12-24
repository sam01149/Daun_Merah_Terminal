# Daun Merah — Rujukan Riset Akademis (Constraint / Method / Application Papers)

```
=== ATURAN FILE INI (WAJIB PATUH — SOT: ATURAN.md di root) ===
TUJUAN   : Daftar pustaka permanen — dokumen/paper peneliti eksternal + relevansinya ke Daun Merah.
BOLEH    : Sitasi TERVERIFIKASI ke sumber primer (author/tahun/jurnal dicek via web, bukan dari
           klaim LLM) + tipe (Constraint/Method/Application) + temuan inti + implikasi ke proyek.
DILARANG : Riset internal/eksperimen sendiri (-> daun_merah_riset.md), sitasi belum diverifikasi,
           changelog (-> daun_merah.md).
FORMAT   : Tabel per kategori topik: | Paper | Tipe | Temuan inti | + blok "Implikasi untuk
           Daun Merah" per kategori.
Entri yang melanggar = salah tempat, wajib dipindah.
```

> **Dibuat:** 2026-07-10 (Session 155, lanjutan)
> **Tujuan:** perpustakaan rujukan permanen yang dicek SEBELUM memulai proyek makro/forex baru di Daun Merah — supaya tidak menghabiskan waktu membuktikan ulang batas yang sudah diketahui literatur (pola yang terjadi di riset NFP, lihat [[nfp-causal-research-framework]] / Session 150-153 di `daun_merah.md`).
> **Metodologi verifikasi:** semua sitasi di bawah dicek via web search terhadap sumber primer (NBER/JSTOR/jurnal/RePEc) sebelum dimasukkan — bukan disalin mentah dari konsultasi LLM lain. Kalau ada sitasi baru mau ditambahkan ke file ini, verifikasi dulu (author/tahun/jurnal), jangan percaya nama paper dari LLM tanpa cek.

### Rujukan pendidikan nonakademis — audit Analisa S474 (2026-11-07)

Materi berikut menjelaskan metode yang dibandingkan dengan aplikasi; bukan paper atau bukti strategi menghasilkan keuntungan. Penulis/penerbit: Prime Terminal Academy, tanpa tanggal publikasi yang terverifikasi.

| Dokumen primer | Tipe | Temuan inti / batas verifikasi |
|---|---|---|
| [Trend and momentum check](https://prime-terminal.com/academy/lesson/trend-and-momentum-check) | Method, pendidikan | Halaman isi diverifikasi web 7 Nov 2026: EMA200 Daily menentukan sisi; EMA21/100 H4 serta gap > ATR14 H6 menentukan momentum. SMA/MACD bukan ukuran identik. |
| [Spot a choppy market](https://prime-terminal.com/academy/lesson/spot-a-choppy-market) dan [The macro filter](https://prime-terminal.com/academy/lesson/the-macro-filter) | Method, pendidikan | Arsip transkrip lokal audit 10 Okt: struktur range dan dua cross EMA21/100 H1 dalam 250 bar; range dapat berada di dalam tren/makro jelas. Web 7 Nov hanya mengembalikan kerangka, bukan verifikasi ulang isi transkrip. |
| [Entry area and trigger](https://prime-terminal.com/academy/lesson/entry-area-and-trigger) dan [Trigger, session and exits](https://prime-terminal.com/academy/lesson/trigger-session-and-exits) | Method, pendidikan | Arsip yang sama: rejection H1 London/NY; body momentum 0,5–1 ATR dan SL melindungi wick. Range tidak memakai syarat ukuran body; risiko ATR14 H6 1:2. Detail berdasarkan arsip, bukan ekstraksi web baru. |
| [Fading an overreaction](https://prime-terminal.com/academy/lesson/fading-an-overreaction) | Method, pendidikan | Arsip yang sama: koreksi taktis jangka pendek memerlukan cerita rapuh di balik gerak berlebihan; pandangan besar tidak otomatis berubah. Bukan izin fade setiap gerak besar. |

**Implikasi untuk Daun Merah:** cocokkan aturan dengan data yang benar-benar dikirim dan validasi keluaran efektif. Status kontrak atau nama strategi tidak membuktikan syarat terpenuhi. Sumber arsip: `.cache/prime-audit-20261010/transcripts/`; keberadaan pelajaran pada [indeks resmi Academy](https://prime-terminal.com/academy) dikonfirmasi 7 Nov. Temuan kode/probe berada di changelog S474, interpretasi di riset.

Tiga kategori per paper:

- **Constraint** — batas teoritis/empiris: apa yang KEMUNGKINAN tidak bisa dilakukan
- **Method** — pendekatan yang valid untuk domain yang batasnya sudah diketahui
- **Application** — implementasi nyata di trading/kebijakan

---

## 1. Prediktabilitas nilai tukar (relevan: Thesis AI — `pair_recommendation`, `direction`)

| Paper | Tipe | Temuan inti |
|---|---|---|
| Meese & Rogoff (1983), *Journal of International Economics* | Constraint | Model fundamental makro (inflasi, suku bunga, money supply) tidak mengalahkan random walk di horizon pendek. Fondasi seluruh literatur ini. |
| Cheung, Chinn & Pascual (2005) *"Empirical Exchange Rate Models of the Nineties: Are Any Fit to Survive?"* + follow-up 2019 *"Exchange Rate Prediction Redux"* (NBER w23267) | Constraint | Temuan Meese-Rogoff masih bertahan >20 tahun kemudian dan model/spesifikasi/currency yang bagus di satu periode belum tentu bagus di periode lain (regime-dependent). |
| Rossi (2013), *Journal of Economic Literature*, "Exchange Rate Predictability" | Constraint/Method | Survei besar: performa model sangat bergantung rezim, hubungan fundamental berubah antar-waktu, evaluasi out-of-sample jauh lebih penting dari in-sample. |
| Kwas, Beckmann & Rubaszek (2024), *International Journal of Forecasting* 40(1), 268-284, "Are consensus FX forecasts valuable for investors?" | Application | Forecast profesional (median konsensus) berguna sebagai input portofolio meski tidak selalu unggul secara statistik vs benchmark klasik (carry, momentum). |
| Aşırım, İlgar, Aşırım, Salepçioğlu & Asirim (2026), *Financial Innovation* 12:63, "Modeling foreign exchange rates as stochastic difference equations with minimum uncertainty for prediction analysis", DOI 10.1186/s40854-025-00858-w | Method (klaim diragukan — lihat catatan kritis) | Model AR(16) adaptif (Recursive Least Squares, window bergeser di-refit tiap sample) di-fit langsung ke LEVEL harga FX per jam (bukan return). Window training lebih besar → variance & volatilitas (ACF width) koefisien mengecil drastis → diklaim reduksi >60% root-relative-square error prediksi 24 jam ke depan (AUD/USD, EUR/GBP, data jam Metatrader-4 2015-2018), akurasi diklaim setara LSTM/CNN dengan biaya komputasi jauh lebih rendah. |

**Implikasi untuk Daun Merah:** Thesis AI (Call 3 `market-digest.js`) sudah secara implisit konsisten dengan ini — tidak pernah diklaim sebagai "prediksi harga", tapi narasi tesis berbasis kondisi makro/teknikal terkini dengan invalidation trigger eksplisit. Jangan pernah menambahkan fitur yang mengklaim akurasi arah harga FX jangka pendek dari fundamental murni — literatur ini sudah menutup jalur itu.

**Catatan kritis paper Aşırım dkk. (dibaca lengkap 2026-08-17, dikirim user via fitur artikel):** paper ini SAMA SEKALI tidak membandingkan hasil ke baseline random-walk/naif ("harga besok = harga hari ini") — pelanggaran paling dasar terhadap kaidah Rossi (2013) tepat di atas: evaluasi out-of-sample WAJIB terhadap random walk. FX per jam sangat persisten (mendekati unit-root); AR(16) yang di-refit ke LEVEL harga (bukan return/log-diff) nyaris pasti menghasilkan koefisien yang jumlahnya ≈1 (persistence), sehingga model ini kemungkinan besar cuma meniru random walk dengan bungkus statistik rumit — error 0,7–1,9%/24 jam BUKAN bukti skill prediktif tanpa pembanding "tidak berubah". Kelemahan tambahan: tanpa biaya transaksi/spread, hanya 1 periode 2015-2018 (tidak walk-forward lintas rezim), hanya 2 pair, segmen RLS overlapping (residual berkorelasi, understate uncertainty). **Verdict: paper ini justru MEMPERKUAT sikap skeptis §1 di atas, bukan mengoreksinya.** Dicatat sebagai referensi/jebakan kalau ide serupa (adaptive AR/RLS sebagai modul prediksi harga) muncul lagi di masa depan — BUKAN kandidat implementasi. Tidak ada tindakan untuk Daun Merah: Plan W tetap beku sampai gate n≥100 (lihat `professional_llm_trader/`), dan arsitektur Daun Merah (AI-fundamental+gate) tidak butuh modul black-box price-only semacam ini.

---

## 2. Data makro vs konsensus pasar (relevan: proyek NFP — sudah STOP)

| Paper | Tipe | Temuan inti |
|---|---|---|
| Klein (2022) | Constraint | Model berbasis indikator publik sangat sulit mengalahkan median konsensus profesional — informasinya sudah diketahui & diproses semua peserta pasar. |

**Status:** sudah dipakai penuh di [[nfp-causal-research-framework]]. Proyek NFP STOP (0/25 Fase 1 + 3 celah tuntas). Jangan diusulkan ulang tanpa data/metode genuinely baru.

---

## 3. Nowcasting — kondisi ekonomi saat ini, bukan prediksi masa depan (relevan: Labour Market Assessment, sudah dieksekusi S154)

| Paper | Tipe | Temuan inti |
|---|---|---|
| Giannone, Reichlin & Small (2008), *Journal of Monetary Economics* 55, 665-676, "Nowcasting: The Real-Time Informational Content of Macroeconomic Data" | Method | Metode formal mengevaluasi dampak marjinal tiap rilis data intra-bulan terhadap estimasi kondisi ekonomi saat ini ("jagged edge" data — rilis tidak sinkron). Kerja seminal nowcasting bank sentral. |

**Implikasi:** [[labour-market-assessment-pivot]] (blok Ketenagakerjaan di detail USD, `api/_labour_market.js`) SECARA SEMANGAT sudah menjalankan prinsip ini — "9 dari X indikator searah" adalah nowcast kondisi tenaga kerja saat ini, bukan prediksi rilis mendatang, dengan label eksplisit "Konteks, bukan sinyal — data sudah priced-in". Paper ini memberi dasar metodologis retroaktif untuk pendekatan yang sudah dipilih. Pola ini bisa direplikasi untuk dimensi makro lain (inflasi, growth) kalau user minta assessment serupa.

---

## 4. Kombinasi indikator/forecast (relevan: agregasi banyak indikator jadi satu label)

| Paper | Tipe | Temuan inti |
|---|---|---|
| Bates & Granger (1969) | Method | Kombinasi beberapa forecast biasanya lebih akurat & robust (MSFE lebih rendah) daripada satu model terbaik. |
| Timmermann (2006), survei | Method | Konfirmasi: kombinasi forecast umumnya menang vs model tunggal. |
| Literatur "forecast combination puzzle" (mis. Claeskens et al., *Solving the Forecast Combination Puzzle* 2023) | Constraint | Bobot optimal (estimated optimal weights) sering justru KALAH dari simple average di aplikasi nyata — rata-rata sederhana lebih robust daripada pembobotan canggih. |

**Implikasi:** ini justru validasi desain existing — `buildAssessment()` di labour market pakai **agreement count sederhana** (berapa dari N indikator searah), bukan bobot statistik rumit. Forecast combination puzzle bilang itu pilihan yang tepat, bukan penyederhanaan yang kurang canggih. Jangan "upgrade" ke pembobotan optimal tanpa bukti kuat — literatur justru mengarah ke arah sebaliknya.

---

## 5. Efek informasi bank sentral (relevan: invalidation trigger seputar FOMC/rate decision)

| Paper | Tipe | Temuan inti |
|---|---|---|
| Nakamura & Steinsson (2018), *Quarterly Journal of Economics* 133(3), 1283-1330, "High-Frequency Identification of Monetary Non-Neutrality: The Information Effect" | Constraint/Method | Pengumuman bank sentral bergerakkan pasar bukan cuma lewat perubahan suku bunga itu sendiri, tapi juga lewat "information effect" — mengungkap info privat bank sentral tentang kondisi ekonomi yang mengubah ekspektasi pasar terhadap growth/inflasi. |

**Implikasi:** kalau Thesis AI atau invalidation trigger menyinggung keputusan FOMC/ECB, jangan hanya baca arah suku bunga (hawkish/dovish) — pertimbangkan juga apakah pasar bereaksi karena *policy shock* (kenaikan/penurunan itu sendiri) atau *information shock* (isi statement mengungkap pandangan bank sentral soal ekonomi yang berbeda dari ekspektasi). Belum ada implementasi eksplisit soal ini di kode — dicatat sebagai referensi untuk kalau fitur macro-event interpretation diperdalam.

---

## 6. Reaksi pasar terhadap rilis berita makro (relevan: bug Session 152 & 155 — thesis alert/invalidation salah baca headline)

| Paper | Tipe | Temuan inti |
|---|---|---|
| Andersen, Bollerslev, Diebold & Vega (2003), *American Economic Review* 93(1), 38-62, "Micro Effects of Macro Announcements: Real-Time Price Discovery in Foreign Exchange" | Constraint/Method | Surprise rilis makro (actual vs ekspektasi survei) memicu lonjakan mean FX jangka pendek yang jelas dan cepat; ada *sign effect* — bad news berdampak lebih besar dari good news yang magnitude-nya sama. |

**Implikasi:** mengonfirmasi bahwa fondasi arsitektur kalender Daun Merah (bandingkan actual vs consensus, bukan level absolut) sudah benar secara literatur. Relevan langsung ke dua bug yang baru diperbaiki: Session 152 (Thesis Alert salah kutip "Currency Strength Chart" — itu price-derived, bukan surprise rilis, jadi memang seharusnya diabaikan sebagai bukti kontradiksi) dan Session 155 (invalidation trigger salah comot currency di luar pair). Paper ini memberi alasan akademis kenapa aturan "surprise vs consensus, bukan level harga" itu prinsip yang benar untuk dipertahankan ketat di prompt manapun yang menghasilkan trigger/alert.

---

## 7. ⚠️ Positioning spekulatif/retail sebagai sinyal kontrarian (relevan: **fitur LIVE** — Retail Sentiment `api/feeds.js`, dipakai di Journal/Sizing/Scenario Comparison)

| Paper | Tipe | Temuan inti |
|---|---|---|
| Klitgaard & Weir (2004), *Federal Reserve Bank of New York Economic Policy Review*, "Exchange Rate Changes and Net Positions of Speculators in the Futures Markets" | Constraint | Data CFTC net position spekulan berkorelasi **kontemporer** kuat dengan pergerakan FX mingguan — TAPI hubungan itu **tidak terbukti prediktif** untuk pergerakan ke depan. |
| Menkhoff & Taylor (2007), *Journal of Economic Literature*, "The Obstinate Passion of Foreign Exchange Professionals: Technical Analysis" | Application | 30-40% trader FX profesional mengaku analisis teknikal jadi basis keputusan utama horizon pendek — memberi konteks kenapa positioning ekstrem retail sering jadi mitos "kontrarian" di kalangan trading tanpa dasar akademis kuat. |
| Menkhoff (2008), *Journal of Empirical Finance*, "Investor Sentiment in the US-Dollar" | Application | Sentimen investor punya orientasi non-linear jangka panjang terhadap PPP — bukan sinyal kontrarian jangka pendek sederhana. |

**⚠️ Ini temuan paling penting dari riset kali ini, dan berbeda dari yang lain karena menyentuh fitur yang SUDAH LIVE dan mendorong keputusan nyata (bukan proyek yang sudah di-kill seperti NFP).**

Pencarian literatur akademik (bukan blog trading) untuk "retail positioning ekstrem = sinyal reversal" mayoritas hanya menemukan konten praktisi/blog trading tanpa validasi statistik formal — kecuali Klitgaard & Weir (2004, NY Fed, sumber paling kredibel yang ditemukan) yang justru **menyangkal** klaim prediktif itu untuk data CFTC (net position spekulan besar, bukan retail myfxbook, tapi mekanismenya serupa: "ekstrem positioning ⇒ reversal"). Ini konsisten dengan pola Klein/Meese-Rogoff: klaim populer trading yang belum tentu punya dasar akademis kuat.

**Ini BUKAN rekomendasi untuk menghapus fitur retail sentiment** — keputusan produk itu ada di tangan user, dan kontrarian retail-positioning tetap dipakai luas di industri (mungkin bekerja di rezim/horizon tertentu yang literatur akademik belum tangkap, atau nilainya lebih sebagai satu input kecil dalam sizing, bukan sinyal berdiri sendiri). Yang saya catat di sini murni supaya user sadar: **belum ada bukti akademis kuat yang saya temukan yang mendukung "retail positioning ekstrem → reversal" sebagai edge statistik**, beda dengan misalnya prinsip surprise-vs-consensus (#6) yang punya dukungan literatur jelas. Kalau suatu saat mau diuji lebih rigor (mis. gaya kill-gate NFP), ini titik awal yang tepat — dan kemungkinan hasilnya sejalan dengan Klitgaard & Weir.

---

## 8. Efektivitas indikator teknikal & sistem hibrida (relevan: **fitur LIVE** — Confluence Zones & Analisa AI per Pair)

| Paper | Tipe | Temuan inti |
|---|---|---|
| Scopus AI Synthesis Report (2026) *"Technical analysis indicators for forex trading"* | Method / Constraint | Meta-analisis literatur 2010–2024: Tidak ada indikator tunggal yang mendominasi secara konsisten. Sistem hibrida/multi-indicator yang menggabungkan price-derived levels dengan machine learning/adaptasi dinamik terhadap volatility regime memiliki performa terbaik. Bahaya utama adalah multikolinieritas dan overfitting. |

**Implikasi untuk Daun Merah:**

1. **Validasi Arsitektur:** Desain *Confluence Zones* (penggabungan S/R, Fibonacci, Pivot, SMA, Expiry) yang dihitung deterministik di backend sebelum masuk ke prompt Analisa AI sudah 100% sejalan dengan rekomendasi riset ini untuk menggunakan sistem hibrida/multi-indikator guna mengurangi *overfitting* LLM.
2. **Potensi Upgrade (Adaptasi Regim):** Kita bisa membuat toleransi/bobot di `_confluenceZones` dinamis terhadap regim volatilitas (misal: saat volatilitas tinggi/risk-off, kurangi bobot SMA trend-following, naikkan bobot S/R horizontal).
3. **Potensi Noise (Dihindari):** Penambahan model ML optimisasi kompleks (Genetic Algorithm/PSO) atau penambahan indikator momentum redundan (seperti Stochastic/CCI) adalah *noise* yang harus dihindari karena batasan komputasi serverless Vercel Hobby dan risiko multikolinieritas.

---

## 9. Sample size & rigor statistik evaluasi sinyal AI trading (relevan: Plan U — gate fase tes auto-entry & `scripts/backtest_confluence.js`)

| Paper | Tipe | Temuan inti |
|---|---|---|
| Scopus AI Synthesis Report (2026-07-22), *"Evaluating AI/LLM-Generated Financial Trading Signals: Sample Size, Statistical Methodology, and Overfitting Mitigation in Backtesting and Paper Trading"* | Method | Meta-analisis: n ≥ 100 direkomendasikan untuk evaluasi out-of-sample robust (n ≥ 30 cuma batas bawah CLT, sering tidak cukup di praktik); metodologi wajib campuran Monte Carlo, bootstrap/permutation test, t-test/Wilcoxon, dan walk-forward expanding-window; kalibrasi pakai MAE/RMSE/MAPE/R² + metrik kalibrasi (Brier score, expected calibration error); mitigasi overfitting via sampel besar + cross-validation + regularisasi. §5.1 *"Multi-Asset, Multi-Market Testing"*: validasi lintas aset/pasar wajib untuk memastikan generalisasi — sitasi [1][16][40][41] (dikoreksi 2026-07-23 dari nomor #8/#21/#22 yang salah alamat di draf pertama; #22 lama bahkan bukan paper trading — soal bias geografis rekomendasi LLM). Rujukan primer §5.1: [1] Li et al. (2026, *Proc. ACM SIGKDD*) — LLM-based investing strategies; [16] Umadevi et al. (2023, *I-SMAC*) — neural network forex forecasting; [40] Friday et al. (2024, *LNEE*) — ML untuk forex decision-making; [41] Mishra et al. (2025, *AIP Conf. Proc.*) — survei ML algorithmic trading. |

**Implikasi untuk Daun Merah:**

1. **Sudah diimplementasi & dipakai (2026-07-22, `scripts/_stats.js`):** bootstrap 95% CI, permutation test, dan Wilcoxon rank-sum sekarang dipakai di `backtest_confluence.js` — respons langsung terhadap rekomendasi §2.2 report ini. Contoh hasil: beda bounce-rate skor tinggi vs rendah **p=1,000** (permutation) / **p=0,891** (Wilcoxon) — belum signifikan secara statistik pada n saat ini (lihat entri riset aktif di `daun_merah_riset.md`).
2. **Sudah diimplementasi tapi BELUM diterapkan (2026-07-22, `scripts/_stats.js`):** fungsi Brier score & Expected Calibration Error sudah dibuat reusable di modul yang sama (bukan dari nol) — tinggal dipakai untuk item #6 Plan U (kalibrasi antar-provider AI) begitu sampel `confidence_calibration` per provider di `setup_log_auto:v1` cukup (gate n≥100, lihat `daun_merah_progress.md`).
3. **Landasan Plan U Cross-Domain Validation Tahap 2:** §5.1 (sitasi di atas) jadi dasar akademis kenapa validasi Non-USD Cross Pairs harus jadi protokol terpisah (out-of-domain), bukan diasumsikan otomatis berhasil dari hasil in-domain Major USD Pairs — lihat entri riset aktif terkait di `daun_merah_riset.md`.
4. **Belum diimplementasi sama sekali, kandidat item #10 Plan U (nunggu rentang data lebih panjang, lihat `daun_merah_progress.md`):** walk-forward expanding-window untuk gating berbasis rezim — beda dari #2 di atas, ini bukan cuma nunggu n≥100 tapi butuh rentang WAKTU historis lebih panjang (>60 hari, lintas rezim/tahun) supaya ada cukup window temporal untuk digeser.

---

## 10. Manajemen risiko sistem trading otomatis — filter stacking, circuit breaker, regime gate, correlation cap (relevan: audit celah "kesalahan trader" Plan U, 2026-07-28)

4 Scopus AI Synthesis Report (2026-07-28) merespons audit kode yang menemukan 4 celah di pipeline auto-entry (AI Kritikus tidak terpasang, tidak ada circuit breaker loss beruntun, `risk_regime` cuma teks di prompt, tidak ada cap eksposur lintas-pair) — dan kekhawatiran user bahwa menambahkan ke-4 gate sekaligus akan membuat sistem terlalu ketat. Sitasi inti (4 dari puluhan yang dikutip tiap report) **diverifikasi manual via web search terhadap sumber primer** sesuai aturan file ini:

| Paper | Tipe | Temuan inti |
|---|---|---|
| Varma (2025), *"The False Promise of Drawdown Rules: New Evidence and a Better Framework"*, Journal of Portfolio Management 52(1), 145-161, DOI 10.3905/jpm.2025.1.765 | Constraint | Ambang drawdown TETAP (fixed) bisa memperkuat kerugian alih-alih menahannya (data ETF & long-short 1993-2022); metrik CDAP (coherent drawdown-adjusted performance) dan kerangka adaptif berbasis rezim pasar + sinyal risiko sistematik jauh lebih robust dari aturan biner. |
| Moreira & Muir (2017), *"Volatility-Managed Portfolios"*, Journal of Finance 72(4), 1611-1644 | Method | Portofolio yang menurunkan UKURAN posisi (bukan berhenti total) saat volatilitas naik menghasilkan alpha & Sharpe ratio jauh lebih tinggi — berlaku lintas banyak faktor termasuk **currency carry trade**. Bukti landasan kenapa "reduce size" > "skip entirely" untuk gate volatilitas. |
| Zhao, Ledoit & Jiang (2023), *"Risk Reduction and Efficiency Increase in Large Portfolios: Gross-Exposure Constraints and Shrinkage of the Covariance Matrix"*, Journal of Financial Econometrics 21(1), 73-105 | Method | Shrinkage estimator korelasi/kovarians yang dipilih tepat SELALU mengalahkan batas gross-exposure sembarangan — tapi studi ini berbasis portofolio besar (institusional), penerapan ke skala retail 4-pair Daun Merah bersifat heuristik, bukan literal. |
| Subrahmanyam (1994), *"Circuit Breakers and Market Volatility: A Theoretical Perspective"*, Journal of Finance 49, 237-254 | Constraint | Paper fondasi "magnet effect": circuit breaker (termasuk halt berbasis N-loss-beruntun) bisa PARADOKS memperbesar volatilitas — trader/algo mempercepat aksi mendekati ambang batas untuk menghindari terkunci, ambang kaku (bukan dinamis) berisiko menciptakan halt palsu. |

**Ringkasan sintesis 4 report** (tidak semua ~90 sitasi lain diverifikasi satu-satu — hanya 4 di atas + pola konsisten across 4 report independen):

- **Filter-stacking:** kekhawatiran user TERBUKTI BERALASAN secara literatur — menumpuk filter konservatif memang mengurangi frekuensi trade & bisa menurunkan performa kalau ambangnya STATIS/kaku. TAPI solusinya bukan batalkan filter, melainkan pakai ambang ADAPTIF (regime-switching, Kalman filter, ML) — tidak ada studi yang menguji ke-4 filter bersamaan persis, tapi bukti komponen konsisten mendukung kombinasi asal adaptif.
- **Circuit breaker:** drawdown-based (persentase kerugian) lebih didukung bukti empiris daripada consecutive-loss (hitung kekalahan beruntun) — yang terakhir rawan "magnet effect" (Subrahmanyam 1994, dikonfirmasi ulang di pasar China modern). Kalau mau circuit breaker, prioritaskan berbasis drawdown/volatilitas yang adaptif, bukan sekadar hitung N-loss-beruntun statis.
- **Gate regime volatilitas (VIX):** TIDAK ADA studi head-to-head langsung "skip entry" vs "reduce size" khusus FX — tapi bukti tidak langsung + Moreira & Muir (2017) condong ke "reduce size" (position sizing dinamis) lebih superior untuk drawdown/tail-risk daripada skip total (dianggap "blunt instrument"). Tidak ada ambang VIX universal (rentang 15-59 disitasi, tidak standar) — model dinamis/regime-switching lebih disarankan dari cutoff tetap.
- **Correlation cap:** HRP (Hierarchical Risk Parity), shrinkage estimator, dan gross-exposure constraint sederhana adalah heuristik yang cocok untuk portofolio skala retail 20-50 instrumen TANPA perlu optimasi covariance-matrix penuh — tapi bukti lebih kuat di ekuitas/multi-aset dibanding FX murni, dan portofolio retail justru LEBIH rentan ke lonjakan korelasi saat event makro (bias perilaku + posisi terkonsentrasi) — bukan alasan untuk mengabaikan gate ini di sistem kecil, justru sebaliknya.

**Implikasi untuk Daun Merah:** kalau ke-4 gate dari audit (`daun_merah_progress.md` — audit celah kesalahan trader) jadi dieksekusi, benang merah dari SEMUA topik adalah sama: **pilih ambang dinamis/adaptif, hindari cutoff statis/biner** — bukan batalkan gate-nya. Belum diputuskan eksekusi kode apa pun; nunggu keputusan user pasca-riset ini.

**Update Session 251 (2026-07-28, sesi sama):** Gate C (regime confidence bar) DIHAPUS — celah yang ditemukan user: fungsi ini buta arah (blok confidence rendah saat regime stres TANPA cek align bias vs regime), jadi XAU/USD bullish saat risk_off (selaras teori safe-haven) tetap diblokir walau arahnya sendiri benar. Keputusan: skeptisisme regime seharusnya bagian penalaran AI thesis (yang sudah baca `risk_regime` di prompt Analisa/pre-entry check), bukan filter buta terpisah. Sisa aktif: Gate A, B, D — analisis Moreira & Muir (2017) di atas ("reduce size" > "skip total") jadi TIDAK diterapkan sebagai gate kode terpisah, dikembalikan ke penalaran AI di prompt.

---

## 11. Noise vs sinyal dari stacking gate audit-guard existing (relevan: `api/_auto_entry_guard.js`, 2026-07-28)

Riset lanjutan atas §10 — TUJUANNYA BUKAN cari gate baru, tapi cek apakah menumpuk Gate A (AI Kritikus) + B (drawdown circuit breaker) + D (correlation cap) sekaligus berisiko jadi over-filtering/noise (mengeblok setup yang sebenarnya profitable) dibanding manfaat nyata. (Ditulis saat masih 4 gate — Gate C dihapus sesi yang sama, lihat update di §10 di atas; analisis di bawah ini tentang prinsip stacking filter secara umum, tetap berlaku untuk 3 gate sisa.)

| Paper | Tipe | Temuan inti |
|---|---|---|
| White (2000), *Econometrica* 68(5), "A Reality Check for Data Snooping" | Constraint | Menguji banyak aturan/kondisi pada data yang sama membuat performa "terbaik" yang ditemukan rentan bias seleksi (data snooping) — perlu test formal (Reality Check/bootstrap), bukan asumsi bahwa aturan yang lolos backtest otomatis genuinely superior. |
| Bajgrowicz & Scaillet (2012), *Journal of Financial Economics* 106(3), 473-491, "Technical Trading Revisited: False Discoveries, Persistence Tests, and Transaction Costs" | Constraint | Dari 7.846 aturan trading di DJIA 1897-2011: false discovery rate test menyaring lebih ketat dari metode lama, TAPI bahkan aturan yang lolos persistence test tidak bisa dipilih ex-ante sebagai pemenang masa depan, dan performa in-sample sekalipun HABIS oleh biaya transaksi kecil sekalipun. |

**Verdict jujur, bukan dipaksakan:** TIDAK ditemukan paper yang langsung menguji "stacking N filter risiko independen yang masing-masing sudah bukti-basis (bukan hasil data-mining) menyebabkan over-filtering di sistem trading real" — pola yang sama seperti §7 (retail positioning): literatur akademik finance banyak bicara soal bahaya MENAMBAH/MENGOPTIMASI aturan cari sinyal terbaik (data snooping, disitasi di atas), bukan soal MENUMPUK kontrol risiko yang tiap komponennya sudah divalidasi terpisah dari literatur berbeda (Subrahmanyam 1994, Moreira & Muir 2017, Zhao-Ledoit-Jiang 2023 — lihat §10). Dua hal ini secara konsep berbeda: data-snooping soal mencari-cari SINYAL entry terbaik dari banyak kombinasi; ke-4 gate Daun Merah adalah FILTER PENOLAK yang sudah pre-registered sebelum data dikumpulkan, bukan hasil pencarian kombinasi terbaik.

**Implikasi untuk Daun Merah:** karena tidak ada dasar akademis langsung untuk mengklaim ke-4 gate ini "terlalu banyak" ATAU "aman ditumpuk", **jangan tambah/kurangi gate berdasar riset ini** — pertanyaan "apakah gate ini terlalu sering menahan setup yang sebenarnya TP" adalah pertanyaan EMPIRIS, dan instrumentasinya SUDAH ADA: counter `auto_guard_stats:*` (commit `062fc16`) mencatat frekuensi tiap gate nyala. Yang belum ada — dan SENGAJA belum dibuat karena "lebih besar dari pencatatan ringan yang diminta" (catatan commit `062fc16` sendiri) — adalah pola counterfactual (`_evaluateCanceledGhost`-style) untuk tahu apakah setup yang digagalkan gate itu SEBENARNYA akan TP atau SL kalau tetap dieksekusi. Itu satu-satunya cara valid menjawab noise-vs-sinyal di sini, bukan riset literatur tambahan — cek berkala `setup_stats`/`auto_guard_stats` begitu sampel cukup, bukan sebelum itu.

---

## 12. Mempercepat proses riset kami sendiri (Scopus AI + verifikasi) tanpa mengorbankan rigor (relevan: metodologi file ini sendiri, §"Cara pakai file ini" di bawah)

Dipicu permintaan user 2026-07-28: cari cara mempercepat riset TANPA merusak kualitas (atau kalau bisa meningkatkan) — kalau tidak ada, tidak apa. Ada temuan konkret dan relevan langsung ke workflow verifikasi yang sudah jadi SOT file ini ("semua sitasi dicek via web search terhadap sumber primer, bukan disalin mentah dari klaim LLM").

| Paper | Tipe | Temuan inti |
|---|---|---|
| Khraisha et al. (2024), *Research Synthesis Methods* 15(4), 616-626, "Can large language models replace humans in systematic reviews?" | Constraint | Evaluasi GPT-4 "human-out-of-the-loop" (LLM murni tanpa verifikasi manusia) untuk screening/ekstraksi data: akurasi mentah terlihat setara manusia, TAPI setelah dikoreksi untuk chance agreement + ketidakseimbangan dataset, performa turun jadi tanpa-agreement s/d moderat tergantung rasio data. LLM sendirian BELUM cukup andal untuk sepenuhnya menggantikan verifikasi manusia. |
| Cao et al. (2025), *Annals of Internal Medicine* 178, 389-401, "Development of Prompt Templates for Large Language Model–Driven Screening in Systematic Reviews" | Method | Template prompt generik yang terstruktur dengan baik, diuji ke 48.425 sitasi lintas 10 systematic review: sensitivitas screening abstrak rata-rata **97,7%**, spesifisitas **85,2%** — jauh lebih baik dari pendekatan ad-hoc, membuktikan LLM-assisted screening BISA cepat dan cukup andal KALAU prompt/kriterianya terstruktur jelas, bukan sekadar "baca lalu putuskan". |
| Pham et al. (2016), *Research Synthesis Methods*, "Implications of applying methodological shortcuts to expedite systematic reviews" | Constraint | 3 studi kasus: memotong langkah metodologis (search dipersempit, single-reviewer tanpa cross-check, dst.) membuat rata-rata studi relevan TERLEWAT di 39 dari 143 kemungkinan meta-analisis (14 di antaranya jadi tidak bisa dilakukan sama sekali karena studi tersisa <2) — arah kesimpulan biasanya tidak berubah, tapi presisi estimasi (confidence interval) melebar/kesimpulan jadi lebih lemah. |
| Tricco et al. (2022), *JBI Evidence Synthesis*, "Rapid reviews and the methodological rigor of evidence synthesis: A JBI position statement" | Method | Rapid review yang SAH secara metodologis tetap mempertahankan elemen inti (kriteria eligibilitas jelas di awal, pencarian yang cukup komprehensif untuk pertanyaan spesifik, minimal spot-check kualitas) — "cepat" berarti mempersempit SCOPE pertanyaan (bukan jumlah pertanyaan sekaligus) dan bukan menghapus langkah verifikasi, bukan berarti melonggarkan standar bukti. |

**Sintesis** (bukan dipaksakan — langsung actionable ke workflow file ini):

1. **Konfirmasi validasi arsitektur existing:** kewajiban file ini (WebSearch verifikasi tiap sitasi ke sumber primer sebelum ditulis, bukan salin mentah dari respons LLM/Scopus abstract metadata) itu TEPAT dan punya dasar — Khraisha (2024) membuktikan LLM murni tanpa verifikasi manusia performanya turun signifikan setelah dikoreksi bias. **Jangan pernah dilonggarkan** jadi "percaya judul+abstrak Scopus AI langsung tanpa cek" — itu persis "methodological shortcut" yang Pham (2016) buktikan berisiko melewatkan temuan relevan.
2. **Peluang percepatan nyata yang AMAN (dari Cao 2025):** triase awal (dari puluhan hasil `search_scopus` mentah, pilih mana yang layak dibaca detail/verifikasi) bisa dipercepat dengan kriteria inklusi yang DITULIS EKSPLISIT di awal sebelum search (jenis topik, rentang tahun, jurnal/sumber primer vs predatori, jumlah sitasi minimum) — bukan menilai satu-satu tanpa kriteria. Ini murni mempercepat tahap TRIASE, bukan menggantikan verifikasi akhir yang tetap wajib manual per sitasi yang benar-benar dikutip ke file ini.
3. **Tidak ada rekomendasi mengurangi verifikasi manual** — satu-satunya cara aman mempercepat (triase terstruktur di awal) sudah konsisten dengan cara kerja sesi ini sendiri (2026-07-28: dari ~15 query pencarian, hanya sitasi yang lolos verifikasi web search primer yang masuk §11/§12 di atas).

---

## 13. Kualitas & akurasi eksekusi auto-entry — penempatan SL, jam eksekusi, biaya transaksi, lapis filter sekunder, ensemble LLM (relevan: pipeline auto-entry `api/admin.js` + `vps/daemon.js`, 2026-07-28)

Riset baru atas permintaan user ("apa yang bisa membuat auto-entry lebih akurat & berkualitas"). **Kriteria inklusi ditulis SEBELUM search** (metode §12 poin 2, mempercepat triase tanpa mengurangi verifikasi):

- (a) topik harus menyentuh komponen pipeline auto-entry yang SUDAH ADA — penempatan SL/TP, waktu eksekusi, biaya transaksi, lapis filter sekunder, keandalan keputusan LLM — bukan ide fitur baru;
- (b) jurnal peer-review terindeks Scopus / NBER / working paper bank sentral, tolak blog praktisi;
- (c) empiris diutamakan ≥2005, seminal boleh lebih tua;
- (d) tiap sitasi yang dikutip ke file ini WAJIB lolos verifikasi web ke sumber primer (judul/penulis/jurnal/volume/halaman).

Dari ~90 hasil `search_scopus` mentah lintas 6 query, 8 paper di bawah yang lolos.

### 13a. Kapan aturan stop-loss benar-benar menolong

| Paper | Tipe | Temuan inti |
|---|---|---|
| [Kaminski & Lo (2014), *Journal of Financial Markets* 18, 234-254, "When do stop-loss rules stop losses?"](https://dspace.mit.edu/entities/publication/bb69ca4b-0cdc-487f-831d-63b2e84fafee) | Constraint/Method | Kerangka menilai pengurangan exposure portofolio setelah akumulasi kerugian. Abstrak artikel terverifikasi memakai daily index futures; kebijakan tertentu pada frekuensi lebih panjang dapat meningkatkan expected return dan mengurangi volatilitas. Koreksi 20 September: klaim angka ekuitas 1950-2004 sebelumnya tidak dipertahankan sebagai hasil artikel final ini. Bukan pengujian jarak SL per-entry FX atau kelipatan ATR optimal. |
| Lo & Remorov (2017), *Journal of Financial Markets* 34, 1-15, "Stop-loss strategies with serial correlation, regime switching, and transaction costs" | Constraint | Diuji ke sampel besar saham individual AS: **stop-loss yang KETAT cenderung kalah dari buy-and-hold** dalam kerangka mean-variance karena biaya trading berlebih. Outperformance hanya mungkin untuk aset dengan korelasi serial return cukup tinggi; sebagian strategi berhasil menekan downside risk, tapi tidak substansial. |
| Arratia & Dorador (2019), *Quantitative Finance* 19(11), 1857-1873, "On the efficacy of stop-loss rules in the presence of overnight gaps" | Method | 4 implementasi stop-loss populer diuji pada model return yang MEMASUKKAN overnight gap (loncat harga close→open) dan flash crash, lintas model random walk/autoregressive/regime-switching. Kesimpulan umum: **stop-loss tetap memperbaiki expected risk-adjusted return di pasar naik dan expected return absolut di pasar turun, walau gap dimodelkan** — gap bukan alasan meninggalkan aturan stop. |

**Implikasi untuk Daun Merah:**

1. **Jarak SL relatif volatilitas adalah hipotesis yang perlu diuji, bukan kesimpulan bahwa stop lebih lebar pasti lebih baik.** Koreksi 20 September: Kaminski-Lo meneliti kebijakan exposure portofolio, bukan menetapkan lantai ATR untuk SL per-entry. Ukur jarak SL/ATR, struktur harga, biaya, dan hasil pada risiko uang yang sama; detail kondisi pipeline serta eksperimen internal dirujuk ke `professional_llm_trader/riset.md`, bukan disimpulkan dari paper ini.
2. **Caveat kejujuran:** ketiga paper menguji aturan EXIT atas posisi yang sudah dipegang (mayoritas ekuitas), bukan setup entry ber-R tetap seperti Daun Merah. Analoginya parsial — jangan dikutip seolah membuktikan aturan SL Daun Merah unggul.
3. **Tighten preventif Jumat (`runFridayTightenCycle`) dapat dukungan tidak langsung** dari Arratia & Dorador: aturan stop tetap efektif walau gap akhir pekan diperhitungkan. Tidak ada bukti yang menuntut perubahan perilaku ini.

### 13b. Periodisitas intraday FX — apakah jam eksekusi penting

| Paper | Tipe | Temuan inti |
|---|---|---|
| Andersen & Bollerslev (1997), *Journal of Empirical Finance* 4(2-3), 115-158, "Intraday periodicity and volatility persistence in financial markets" | Method | Kerja seminal (>750 sitasi Scopus): volatilitas intraday FX (sampel DM-dolar 5 menit) punya **pola periodik deterministik yang kuat**, terikat pembukaan/tumpang-tindih sesi dan rilis makro terjadwal; pola ini harus dipisahkan dulu sebelum menyimpulkan apa pun soal persistensi volatilitas. |
| Ito & Hashimoto (2006), *Journal of the Japanese and International Economies* 20(4), 637-664, "Intraday seasonality in activities of the foreign exchange markets: Evidence from the electronic broking system" | Application | Data EBS (quote & transaksi riil USD/JPY & EUR/USD): pola U intraday terkonfirmasi untuk sesi Tokyo & London (tidak untuk New York). **Korelasi volatilitas-aktivitas positif tinggi, korelasi volatilitas-bid/ask spread NEGATIF** (spread paling lebar justru saat aktivitas paling sepi). Volume & volatilitas naik signifikan di sekitar rilis AS, tidak di rilis Jepang. |

**Implikasi untuk Daun Merah:** ini VALIDASI, bukan temuan yang menuntut perubahan. Slot auto-entry saat ini (08:15 & 13:15 UTC, `AUTO_ENTRY_HOURS_UTC` default `8,13` di `vps/daemon.js`) jatuh di pagi London dan menjelang/awal tumpang-tindih London-New York — persis jendela aktivitas tinggi & spread tersempit menurut Ito-Hashimoto. Yang perlu disadari: karena volatilitas per jam berbeda besar secara deterministik, **jarak SL struktural yang sama punya arti risiko berbeda tergantung jam setup lahir**, dan `_evaluateSetups` yang mengevaluasi sentuhan SL/TP dari wick candle H1 paling rawan menghasilkan "SL kena" palsu di jam sepi (spread lebar). Tidak ada rekomendasi menambah jam atau gate jam baru.

### 13c. Biaya transaksi — seberapa besar bias evaluasi tanpa spread

| Paper | Tipe | Temuan inti |
|---|---|---|
| Filippou, Maurer, Pezzo & Taylor (2024), *Journal of Financial Economics* 159, 103886, "Importance of transaction costs for asset allocation in foreign exchange markets" | Constraint | Biaya transaksi punya efek **first-order** pada kinerja portofolio mata uang. Nuansanya penting: biaya proporsional dari quoted bid-ask spread **relatif kecil**; yang menggerus sampai banyak strategi populer jadi tidak profitable adalah **price impact karena volume besar** (dana besar). |
| Hsu, Taylor & Wang (2016), *Journal of International Economics* 102, 188-208, "Technical trading: Is it still beating the foreign exchange market?" | Application | 21.000+ aturan teknikal, 30 mata uang maju & berkembang, 45 tahun data harian, dengan **stepwise test anti data-snooping** dan validasi out-of-sample: masih ditemukan prediktabilitas & excess profitability yang substansial di kedua kelompok mata uang. Biaya transaksi yang dipakai 2 bp (mata uang maju) / 6 bp (berkembang) — **biaya sebesar itu tidak otomatis menghapus profitabilitas**, tapi profitabilitas menurun sepanjang waktu dan lebih kuat di mata uang yang lebih volatil/pasar kurang matang. |

**Implikasi untuk Daun Merah:**

1. **Pembanding sehat untuk nada skeptis §7/§11.** Hsu-Taylor-Wang adalah bukti terkuat yang ditemukan sejauh ini bahwa aturan teknikal di FX BELUM mati setelah dikoreksi data-snooping — sekaligus mengingatkan bahwa edge-nya tipis (ordo basis point) dan meluruh seiring waktu.
2. **Ukuran retail = price impact tidak relevan, spread relevan.** Filippou dkk. memberi dasar kenapa Daun Merah tidak perlu memodelkan price impact sama sekali, TAPI juga kenapa spread nol bukan asumsi netral: `_evaluateSetups` (`api/admin.js`) mengisi entry di harga limit persis dan menilai sentuhan SL/TP dari wick candle H1 **tanpa spread/slippage sama sekali**. Biasnya berarah satu sisi (SL kena lebih cepat, TP kena lebih lambat di dunia nyata), jadi win-rate terukur condong optimis — relevan langsung ke kredibilitas gate n≥100.

### 13d. Lapis filter sekunder & keandalan keputusan LLM

| Paper | Tipe | Temuan inti |
|---|---|---|
| Joubert (2022), *Journal of Financial Data Science* 4(3), hal. 31 dst., "Meta-Labeling: Theory and Framework" | Method | Meta-labeling = lapisan ML sekunder di atas strategi primer, tugasnya **menyaring false positive DAN menentukan ukuran posisi** — bukan cuma veto biner. Kerangka evaluasinya eksplisit: hubungkan metrik klasifikasi biner (precision/recall) dengan metrik strategi (Sharpe, max drawdown); komponen meta-labeling diurai jadi 3 bagian yang efeknya diuji terkontrol. |
| Schoenegger, Tuminauskaite, Park, Bastos & Tetlock (2024), *Science Advances* 10(45), eadp1528, "Wisdom of the silicon crowd: LLM ensemble prediction capabilities rival human crowd accuracy" | Method | Ensemble 12 LLM memprediksi 31 pertanyaan biner vs 925 peramal manusia dalam turnamen 3 bulan: **agregat LLM mengalahkan benchmark tanpa-informasi dan secara statistik tidak bisa dibedakan dari agregat manusia** — padahal riset sebelumnya menunjukkan LLM TUNGGAL (termasuk model frontier) sering gagal mengalahkan benchmark 50%. Temuan sekunder: prediksi LLM membaik 17-28% ketika diberi median prediksi manusia. |

**Implikasi untuk Daun Merah:**

1. **Gate A (AI Kritikus) ternyata punya nama di literatur: meta-labeling.** Konsekuensi yang berguna: cara mengevaluasinya BUKAN "berapa sering ia memveto" (frekuensi `auto_guard_stats:critic_veto` saja), melainkan precision/recall atas kandidat yang diveto vs yang lolos — yang butuh persis data counterfactual yang sudah ditandai belum ada di §11 dan `daun_merah_progress.md` (pola `_evaluateCanceledGhost`). Joubert juga menempatkan **sizing** sebagai bagian sah lapisan ini, menyambung Moreira & Muir (§10, "reduce size" > "skip total") yang sengaja tidak dijadikan gate terpisah.
2. **Titik lemah paling mendasar bukan filternya, tapi bahwa keputusannya dari SATU model.** Schoenegger dkk. adalah bukti peer-review terkuat yang ditemukan bahwa nilai tambah datang dari AGREGASI beberapa model independen, bukan dari rantai veto. Daun Merah sudah punya rantai multi-provider (fallback berurutan, bukan agregasi) + uji konsistensi harian (`runConsistencyCheck`) — instrumen untuk mengetahui apakah ensemble akan mengubah apa pun sebenarnya sudah ada. **Biaya nyata:** agregasi berarti N× call AI per slot; konsisten dengan §4 (forecast combination puzzle) bentuknya harus rata-rata/mayoritas sederhana, BUKAN pembobotan optimal.

**Verdict jujur:** tidak ada satu pun paper di §13 yang menuntut penambahan gate/mekanisme baru. Tiga dari lima arah (SL vs ATR, bias spread, ensemble vs model tunggal) bisa dijawab dengan MENGANALISIS data yang sudah terkumpul, bukan dengan menambah lapisan — konsisten dengan penutup §11. Tidak ditemukan paper peer-review tentang bias resolusi bar (SL & TP tersentuh di candle H1 yang sama, sekarang dilabeli `ambiguous`); itu isu pengukuran internal, dicatat di `daun_merah_riset.md`, bukan di sini.

---

## 14. Apakah ada sistem serupa & ekspektasi realistis "n bakal gimana" (relevan: pertanyaan user 2026-08-03 — auto-entry Daun Merah dibanding trader profesional/riset lain)

Dipicu pertanyaan langsung: apakah ada yang sudah membangun sistem serupa (LLM generate thesis → gate risiko adaptif → conviction sizing, live/paper-traded), dan apakah literatur bisa memberi ekspektasi realistis soal hasil setelah n≥100 setup. Semua sitasi di bawah **diverifikasi manual via WebFetch ke sumber primer** (bukan disalin dari snippet pencarian) sesuai SOP §12 file ini — 1 detail (angka Sharpe spesifik per-simbol paper #1) TIDAK berhasil dikonfirmasi langsung dan ditandai begitu.

| Paper | Tipe | Temuan inti |
|---|---|---|
| Qian et al. (2025), *"When Agents Trade: Live Multi-Market Trading Benchmark for LLM Agents"*, arXiv:2510.11695 (v1 13 Okt 2025) | Application | Benchmark **LIVE sungguhan** (bukan backtest), Agustus-September 2025, crypto+saham: 5 LLM (GPT-4o, GPT-4.1, Claude-3.5-haiku, Claude-sonnet-4, Gemini-2.0-flash) × 4 arsitektur agent. Sistem paling dekat sebagai analog "LLM thesis → dieksekusi → dilaporkan performa" yang ditemukan — tapi bukan FX, bukan skala retail kecil, tidak ada circuit-breaker adaptif/conviction-sizing eksplisit. **Catatan kejujuran:** angka contoh (mis. "TSLA return 40,83%/Sharpe 6,47") ADA di paper tapi tidak berhasil diverifikasi ulang dari teks yang terekstrak — jangan dikutip sebagai angka pasti tanpa cek manual tabel PDF. |
| Li, Zeng, Xing, Xu & Xu (2025), *"Profit Mirage: Revisiting Information Leakage in LLM-based Financial Agents"*, arXiv:2510.07920 (v1 9 Okt 2025) | Constraint | Win-rate/Sharpe mengesankan yang dilaporkan banyak paper LLM-trading **runtuh setelah melewati batas knowledge window model** — akibat information leakage/look-ahead bias. Merilis benchmark FinLake-Bench (leakage-resistant) + framework FactFin (counterfactual simulator) untuk deteksi. |
| Xia, You, Wang, Liu, Qi, Wu & Zhang (2026), *"Agentic Trading: When LLM Agents Meet Financial Markets"* (survei 77 studi), arXiv:2605.19337 (v1 19 Mei 2026) | Constraint | Bidang LLM-trading agent secara umum masih **imatur**: dari subset 19 studi empiris yang diaudit, hanya 2 pakai protokol evaluasi konsisten, 1 mendokumentasikan biaya transaksi eksplisit, TIDAK ADA yang capai level reproducibility tertinggi (R3). "Protocol incomparability" jadi masalah struktural bidang ini. |
| Deep, Deep & Lamptey (2025), *"Interpretable Hypothesis-Driven Trading: A Rigorous Walk-Forward Validation Framework for Market Microstructure Signals"*, arXiv:2512.12924 (v1 15 Des 2025) | Method | Bukan LLM, tapi kalibrasi ekspektasi n: walk-forward 34 periode independen, 5 pola microstructure, 100 saham AS 2015-2024 — hasil agregat Sharpe **0,33, p=0,34 (TIDAK signifikan)**, annualized return 0,55%, max DD -2,76%. Edge kecil di sinyal sistematis butuh jauh lebih dari ratusan sampel untuk keluar dari noise. |
| Li, Gonsalves, Li, Yoon & Wang (2026, Harvard AI/Robotics Lab + HBS), *"TrustTrade: Human-Inspired Selective Consensus Reduces Decision Uncertainty in LLM Trading Agents"*, arXiv:2603.22567 (v1 23 Mar 2026) | Method | Multi-agent LLM trading dengan bobot **dinamis berdasar kesepakatan semantik/numerik antar-agent** (bukan uniform trust ke semua model) + anchor sinyal temporal + memory reflektif. Konsep berdekatan dengan rencana kalibrasi lintas-provider Daun Merah, tapi berbasis consensus-weighting, bukan Brier/ECE per-provider. |
| Barot & Borkhatariya (2026), *"PolySwarm: A Multi-Agent Large Language Model Framework for Prediction Market Trading and Latency Arbitrage"*, arXiv:2604.03888 (v1 4 Apr 2026) | Method | 50 persona LLM, confidence-weighted Bayesian combination + **quarter-Kelly position sizing** — konsep sizing berbasis confidence paling mirip conviction-sizing Daun Merah yang ditemukan. Untuk prediction market (Polymarket), bukan FX. **Tidak ada hasil trading live/riil dilaporkan** — evaluasi hanya Brier score/kalibrasi/log-loss di simulasi. |
| Xue (2026), *"Representation Signatures and Risk-Feedback Alignment in LLM Trading Agents"*, arXiv:2605.28850 (v1 16 Mei 2026) | Application | Testbed TradeArena, risk-gate diuji lintas 5 provider modern (GPT-5.5, Gemini 3.1 Pro, Kimi K2.5, GLM-5, Claude Opus 4.7) — tapi cap posisi **TETAP** (20%/35%/50%, bukan drawdown adaptif per-regime seperti Gate B Daun Merah) dan TIDAK ditautkan ke conviction/confidence model (diperlakukan sebagai parameter kebijakan eksternal). |

**Jawaban langsung ke pertanyaan user:**

1. **"Ada yang sudah kerjakan seperti kita?"** — Tidak ditemukan satu pun paper yang menggabungkan kelima komponen Daun Merah sekaligus (multi-provider fallback thesis-gen, conviction-sizing 0,5x/1,0x, drawdown circuit breaker adaptif-per-regime, correlation cap co-exposure fundamental, gate kalibrasi Brier/ECE lintas-provider) dalam satu pipeline paper-trading FX retail. Komponen individualnya masing-masing ADA presedennya di riset terpisah (lihat tabel), tapi kombinasi persis ini tampak **genuinely jarang/belum diteliti langsung** — dikonfirmasi tidak langsung oleh survei Xia et al. (2026) yang menyimpulkan bidang ini masih kekurangan protokol evaluasi standar secara umum. Bukan berarti pendekatan Daun Merah salah — justru artinya tidak ada "jawaban dari literatur" untuk disalin, harus tetap dibuktikan sendiri dari data live.
2. **"n bakal gimana?"** — Literatur TIDAK memberi angka win-rate/Sharpe spesifik yang bisa dijadikan target realistis untuk n~100-300 setup FX retail (gap literatur, jujur dilaporkan sebagai "tidak ditemukan" bukan dipaksakan). Sinyal tidak langsung yang ADA: (a) Deep/Deep/Lamptey (2025) — bahkan dengan 34 periode walk-forward independen atas ratusan sampel, sinyal microstructure "kecil" tetap gagal signifikan (p=0,34); edge tipis butuh jauh lebih banyak dari n=100 untuk keluar dari noise statistik biasa. (b) Li et al. (2025, Profit Mirage) — angka performa "bagus" yang dilaporkan banyak paper LLM-trading justru rawan inflated oleh information leakage, jadi ekspektasi yang realistis untuk n=100 pertama Daun Merah **BUKAN "harus profitable signifikan"**, melainkan "cukup untuk mulai membedakan noise dari sinyal, bukan capaian akhir". Ini menguatkan (bukan mengubah) kriteria existing Plan U: gate n≥100 sebagai syarat MINIMUM untuk mulai bicara, bukan jaminan hasil positif.
3. **Poin baru yang relevan untuk direnungkan (bukan tindakan wajib):** Agent Market Arena (Qian et al. 2025) menemukan **pemilihan model LLM berdampak minimal terhadap variasi performa dibanding arsitektur agent-nya** — kalau pola ini berlaku juga di Daun Merah, implikasinya rencana kalibrasi Brier/ECE lintas-provider (item #6 Plan U, `daun_merah_progress.md`) mungkin menemukan bedanya lebih kecil dari yang diasumsikan. Ini BUKAN alasan membatalkan item #6 — cek empiris tetap lebih valid dari asumsi literatur luar domain — tapi jadi ekspektasi yang lebih realistis saat menafsirkan hasilnya nanti.

**Implikasi untuk Daun Merah:** tidak ada rekomendasi tambah/ubah kode dari riset ini. Konfirmasi terkuat: sikap konservatif existing (gate n≥100 sebagai syarat minimum bukan cukup, bootstrap/permutation test, skeptisisme terhadap klaim performa) SEJALAN dengan arah kritik literatur LLM-trading terkini (Profit Mirage, survei Xia et al.), bukan berlebihan/paranoid.

---

## 15. Arsitektur workflow keputusan LLM bertahap (relevan: AATAS — Call 1 makro-only, Call 2 teknikal, Gate A Kritikus, `checklist_pct`; pertanyaan user 2026-08-31 "workflow AATAS ini harusnya bagus kah?")

Dipicu pertanyaan langsung apakah BENTUK workflow AATAS (bukan hasil tradingnya) punya dasar riset. Beda dari §13d/§14 yang menilai komponen (meta-labeling, ensemble, ekspektasi n): di sini yang dinilai adalah keputusan arsitektur — memecah 1 panggilan jadi 2, mengunci arah di panggilan pertama, menyembunyikan data teknikal dari panggilan makro, menegakkan aturan di KODE, dan meminta model menilai dirinya sendiri lewat `checklist_pct`. Semua sitasi diverifikasi ke sumber primer (ACL Anthology/PMLR/ICLR/NeurIPS/arXiv/DOI Scopus) sesuai SOP §12.

### 15a. Yang MEMBENARKAN desain AATAS

| Paper | Tipe | Temuan inti |
|---|---|---|
| Shi, Chen, Misra, Scales, Dohan, Chi, Schärli & Zhou (2023), *ICML*, PMLR 202:31210-31227, "Large Language Models Can Be Easily Distracted by Irrelevant Context" | Constraint | Dataset GSM-IC: menambahkan kalimat yang tidak relevan ke soal membuat performa model anjlok **bahkan pada soal yang versi bersihnya dijawab benar**. Chain-of-thought & least-to-most sama-sama rentan; yang menolong antara lain self-consistency dan contoh yang memuat konteks tak relevan. |
| Chen, Chi, Wang & Zhou (2024), *ICML*, PMLR 235:6596-6620, "Premise Order Matters in Reasoning with Large Language Models" | Constraint | LLM rapuh terhadap URUTAN premis walau isi tugasnya identik: mengurutkan premis sesuai alur pembuktian menaikkan akurasi drastis, sedangkan permutasi urutan bisa menjatuhkan performa **>30%** (benchmark R-GSM). |
| Huang, Chen, Mishra, Zheng, Yu, Song & Zhou (2024), *ICLR 2024*, "Large Language Models Cannot Self-Correct Reasoning Yet" | Constraint | *Intrinsic self-correction* (model memperbaiki jawabannya sendiri TANPA umpan balik eksternal) umumnya **menurunkan** performa, bukan menaikkan. Perbaikan yang dilaporkan di literatur lain umumnya berasal dari sinyal eksternal, bukan dari introspeksi model. |
| Wu, Zeng, Zhang, Tan, Shen & Jiang (2024), *EMNLP 2024 Main* (2024.emnlp-main.714), arXiv:2405.14092, "Large Language Models Can Self-Correct with Key Condition Verification" (ProCo) | Method | Kebalikannya berlaku kalau ada VERIFIER: menutup satu kondisi kunci di soal lalu meminta model memprediksinya ulang dari jawabannya sendiri (verify-then-correct) memberi +6,8 EM (open-domain QA), +14,1 akurasi (aritmetika), +9,6 (commonsense) dibanding Self-Correct biasa. Artinya koreksi diri berguna kalau digantung pada pemeriksaan yang bisa diverifikasi, bukan pada opini model. |
| Xiao, Sun, Luo & Wang (2024/2025), arXiv:2412.20138 (v7, 3 Jun 2025), "TradingAgents: Multi-Agents LLM Financial Trading Framework" | Application/Method | Arsitektur meniru firma trading: analis fundamental/sentimen/teknikal terpisah, peneliti Bull vs Bear, tim risk. Inovasi eksplisit: **structured communication** (agen bertukar laporan terstruktur, bukan riwayat percakapan bebas) untuk menghindari "telephone effect", dan debat bahasa alami DIBATASI hanya untuk tim peneliti & risk. Klaim hasil: unggul atas baseline pada cumulative return, Sharpe, max drawdown (klaim penulis, bukan replikasi independen). |
| Yu, Yao, Li, Deng, Jiang, Cao, Chen, Suchow, Cui, Liu, Xu, Zhang, Subbalakshmi, Xiong, He, Huang, Li & Xie (2024), *NeurIPS 2024*, "FinCon: A Synthesized LLM Multi-Agent System with Conceptual Verbal Reinforcement for Enhanced Financial Decision Making" | Application | Hierarki manager-analis + komponen risk control dua lapis, termasuk self-critique episodik yang memutakhirkan "keyakinan investasi sistematis" dan disebarkan SELEKTIF ke node relevan — menurunkan overhead komunikasi sekaligus menaikkan performa. |
| Schall dkk. (2026), *Autonomous Intelligent Systems*, DOI 10.1007/s43684-026-00136-1, "Safe integration of Large Language Models into industrial process control: a multi-agent architecture with P&ID-grounded validation" | Method | Pola pengaman domain safety-critical: usulan LLM divalidasi terhadap model formal (P&ID) SEBELUM dieksekusi — analog langsung "AI mengusulkan, kode yang menggerbang" seperti Gate 1/Gate 6 AATAS. |

**Implikasi (positif) untuk AATAS:**

1. **Menyembunyikan data teknikal dari Call 1 lebih kuat daripada melarangnya lewat kalimat prompt** — Shi dkk. (2023) menunjukkan konteks tak relevan merusak penalaran walau modelnya "tahu" itu tak relevan. `_stripIndicatorLines` + pemisahan blok data di `api/admin.js` adalah implementasi yang benar dari temuan ini, bukan kosmetik.
2. **Urutan makro→teknikal adalah intervensi nyata, bukan selera** — Chen dkk. (2024) membuktikan urutan premis mengubah akurasi hingga >30% pada tugas yang isinya identik.
3. **Penegakan di KODE (`_aatasGate1CodeCheck`, regex indikator, RR dihitung kode, kanonikalisasi verdict) adalah bagian paling didukung riset dari seluruh AATAS** — Huang dkk. (2024) menutup jalur "AI memeriksa dirinya sendiri", Wu dkk. (2024) & Schall dkk. (2026) menunjukkan jalur yang berhasil adalah verifikasi eksternal/formal atas keluaran AI.
4. **Handoff antar-call berbentuk JSON skema-terkunci, bukan prosa** — persis anti-"telephone effect" yang disebut TradingAgents.
5. **Pemisahan peran (analis makro / analis struktur / kritikus)** sejalan dengan arsitektur arus utama di literatur (TradingAgents, FinCon).

### 15b. Yang MENANTANG desain AATAS

| Paper | Tipe | Temuan inti |
|---|---|---|
| Ermakova dkk. (2026), *CHIIR 2026*, DOI 10.1145/3786304.3787879, "Confirmation, Framing, and Position Biases in LLM Responses" | Constraint | Jawaban LLM bergeser sistematis mengikuti framing & posisi informasi di dalam prompt, termasuk kecenderungan mengonfirmasi premis yang sudah dinyatakan. |
| Malmqvist (2025), *LNNS* (SAI), DOI 10.1007/978-3-031-92611-2_5, "Sycophancy in Large Language Models: Causes and Mitigations" (55 sitasi) | Constraint | Sycophancy = kecenderungan model menyetujui pendapat yang sudah dinyatakan di dalam konteks walau salah; akarnya di optimisasi preferensi manusia (RLHF), bukan sekadar gaya bahasa. |
| Leng dkk. (2025), *ICLR 2025*, "Taming Overconfidence in LLMs: Reward Calibration in RLHF" | Constraint | Model hasil RLHF **overconfident secara sistematis** pada confidence yang diverbalkan; butuh kalibrasi reward khusus untuk memperbaikinya. |
| Chhikara dkk. (2025), *TMLR*, "Mind the Confidence Gap: Overconfidence, Calibration, and Distractor Effects in Large Language Models" | Constraint | Celah kalibrasi bertahan lintas model & tugas, dan MEMBURUK saat ada distraktor — persis kondisi prompt trading yang padat data. |
| Ni dkk. (2025), *LNCS*, DOI 10.1007/978-981-96-1710-4_10, "Are Large Language Models More Honest in Their Probabilistic or Verbalized Confidence?" | Constraint | Confidence yang DIUCAPKAN model dan probabilitas internalnya berbeda keandalannya — angka persen yang ditulis model tidak otomatis mewakili keyakinannya. |
| MacGregor (1994), *International Journal of Forecasting* 10(2), DOI 10.1016/0169-2070(94)90018-3, "Judgmental decomposition: when does it work?" | Constraint | Dekomposisi penilaian **tidak selalu** menolong — manfaatnya bersyarat (komponen harus bisa dinilai lebih akurat daripada keseluruhan). *Catatan kejujuran: abstrak tidak tersedia lewat Scopus API dan paper belum dibaca penuh — dipakai hanya sebagai penanda kondisionalitas, JANGAN dikutip untuk angka/efek spesifik.* |
| Armstrong (2006), *International Journal of Forecasting*, DOI 10.1016/j.ijforecast.2006.04.006, "Findings from evidence-based forecasting: Methods for reducing forecast error" | Method | Ringkasan bukti prinsip peramalan berbasis bukti (termasuk kapan dekomposisi & kombinasi menolong) — rujukan payung untuk klaim "dekomposisi bersyarat, kombinasi hampir selalu menolong". |
| Saha dkk. (2025), *ICAIF 2025*, DOI 10.1145/3768292.3770387, "Large Language Model Agents for Investment Management: Foundations, Benchmarks, and Research Frontiers" | Constraint | Survei mutakhir bidang LLM-agent investasi (fondasi, benchmark, frontier) — menguatkan gambaran §14 bahwa protokol evaluasi bidang ini belum matang. |
| Shu dkk. (2026), *IEEE BigComp 2026*, DOI 10.1109/BigComp68355.2026.00019, "ForexAgent: Identifying Trading Strategies in Forex Markets with Large Language Models" | Application | Salah satu dari sedikit paper LLM-agent yang benar-benar di domain FX (mayoritas literatur di ekuitas/kripto) — penanda bahwa pembanding langsung untuk Daun Merah masih sangat tipis. |

**Implikasi (kritis) untuk AATAS:**

1. **Mengunci arah di Call 1 menyembuhkan satu bias dan memasang bias lain.** Tujuannya benar (mencegah rasionalisasi teknikal post-hoc — masalah yang memang terbukti di audit sendiri: fade-tren GC=F/CHF/JPY, kebocoran currency-strength). Tapi Call 2 & Gate A menerima arah itu sebagai FAKTA di dalam prompt, dan literatur sycophancy/confirmation bias (Malmqvist 2025; Ermakova dkk. 2026) memprediksi keduanya condong MENGONFIRMASI premis yang sudah dinyatakan. Kontras arsitektural: TradingAgents & FinCon justru mempertahankan hipotesis tandingan (Bull vs Bear) sampai tahap keputusan.
2. **`checklist_pct` adalah verbalized self-confidence — kelas angka yang riset kalibrasi sebut paling tidak bisa dipercaya** (Leng dkk. 2025; Chhikara dkk. 2025; Ni dkk. 2025). Untungnya kode sudah TIDAK memakainya sebagai gate (`_aatasRejectReason` hanya memakai verdict + dua gate pass/fail). Sikap yang benar: perlakukan sebagai metadata deskriptif, dan jangan dipakai untuk sizing/gating sebelum diuji Brier/ECE (item #6 Plan U, masih terparkir).
3. **Gate A (AI Kritikus) memakai provider yang SAMA dengan Call 1/2** (`cbKey: 'ai:deepseek:experimental'`). Menurut Huang dkk. (2024) itu mendekati intrinsic self-correction; nilai tambah menurut Schoenegger dkk. (2024, §13d) datang dari agregasi model BERBEDA. Kalau Gate A suatu saat dinaikkan dari penasihat fail-open jadi penentu, mengganti providernya (mis. Gemini yang sudah ter-wire sebagai fallback gratis) adalah perubahan satu-variabel yang murah.
4. **Dekomposisi menempatkan gerbang pengikat tepat di komponen terlemah.** MacGregor (1994)/Armstrong (2006): dekomposisi menolong kalau tiap komponen bisa dinilai lebih akurat daripada keseluruhan. Di AATAS, komponen yang MENGIKAT (Call 1: arah dari makro, horizon ~5 hari) justru yang literatur FX-nya paling pesimistis (§1: Meese-Rogoff 1983; Rossi 2013). Konsekuensi jujur: **jangan berharap gerbang makro menambah edge ARAH**; harapkan ia menambah KONSISTENSI (menolak tesis tanpa bukti/konfirmasi). Prediksi terukur yang membedakan dua harapan itu: populasi AATAS mestinya menunjukkan lebih sedikit pembalikan tesis yang saling bertentangan & lebih sedikit setup tanpa driver terverifikasi — bukan otomatis win-rate lebih tinggi.

**Verdict jujur:** dari sisi BENTUK workflow, AATAS ada di sisi yang benar dari literatur pada 4 dari 5 keputusan arsitektur besarnya (isolasi data, urutan premis, penegakan lewat kode, handoff terstruktur). Yang paling bisa diperdebatkan secara riset adalah **penguncian arah tanpa hipotesis tandingan**; artefak yang paling lemah adalah **`checklist_pct` sebagai skor-diri**. Tidak ada satu pun paper di atas yang menuntut penambahan gate baru — perbaikan yang disarankan bersifat mengubah SATU variabel yang sudah ada (provider Kritikus; cek arah dua-arah di Call 1), sejalan dengan §11 (jangan tambah/kurangi gate berdasar literatur saja) dan disiplin isolasi-satu-variabel di `professional_llm_trader/`.

---

## 16. Prediksi level harga emas dengan LSTM/GRU (relevan: XAU/USD dan eksperimen ML)

| Paper | Tipe | Temuan inti |
|---|---|---|
| Marwondo & Hidayah (dipublikasikan 2023; issue 2022), *In Search*, ["Perbandingan Algoritma Long Short-Term Memory (LSTM) dan Gated Recurrent Unit (GRU) untuk Prediksi Harga Emas Dunia"](https://jurnalunibi.unibi.ac.id/ojs/index.php/in_search/article/view/600), DOI [10.37278/insearch.v21i2.600](https://doi.org/10.37278/insearch.v21i2.600) | Method (bukti terbatas) | Data benchmark LBMA 1968-2022 dirata-ratakan dari fixing AM/PM, diurutkan kronologis, dibagi 70/30, lalu diprediksi dari 60 observasi sebelumnya. Dengan satu konfigurasi empat recurrent layer x 64 unit, tanh, dropout, Adam dan 150 epoch, GRU dilaporkan memiliki error lebih rendah daripada LSTM. |

**Catatan kritis setelah membaca PDF lengkap (2026-10-14):** hasil hanya mendukung klaim sempit bahwa GRU menang atas LSTM **pada konfigurasi dan satu split tersebut**. Paper tidak membandingkan keduanya dengan baseline naif *last value/random walk*, tidak memakai walk-forward lintas rezim, tidak melaporkan pengulangan seed/ketidakpastian, dan tidak menguji return, arah, biaya transaksi, drawdown, atau P/L. Status scaler juga tidak cukup rinci untuk memastikan MinMaxScaler di-fit hanya pada data training. Angka tabel tidak konsisten secara matematis: MSE 0,00017 dan 0,00011 seharusnya memberi RMSE sekitar 0,01304 dan 0,01049, bukan 0,1143 dan 0,1087. Error juga dilaporkan pada skala normalisasi tanpa konversi ke USD, sehingga besar kesalahan praktis tidak dapat dibaca. Kode screenshot mengompilasi regresi dengan metrik `accuracy`, yang tidak bermakna untuk target kontinu, walau kesimpulan paper memakai error.

**Implikasi untuk Daun Merah:** paper ini berguna sebagai contoh implementasi pendidikan dan hipotesis bahwa GRU yang lebih sederhana dapat lebih efisien daripada LSTM. Ia bukan bukti adanya edge trading XAU/USD dan tidak cukup untuk mengganti pipeline keputusan yang berjalan. Model level-harga seperti ini baru layak diuji sebagai eksperimen shadow terisolasi jika mengalahkan baseline *last value* pada walk-forward, scaler train-only, metrik sesudah inverse transform dalam USD/return, beberapa seed, serta hasil bersih setelah spread/slippage.

---

## 17. Pembelian saham oleh bank sentral dan interaksi dengan Yield Curve Control (relevan: konteks lintas-aset JPY, bukan sinyal FX)

| Paper | Tipe | Temuan inti |
|---|---|---|
| Fukui & Yagasaki (2026), NBER Working Paper 35886, ["The Impact of Central Bank Stock Purchases: Evidence from Discontinuities in Policy Rules"](https://www.nber.org/papers/w35886), DOI 10.3386/w35886 | Method/Application (working paper, belum peer-reviewed) | Memakai *regression discontinuity* pada ambang tidak resmi pembelian ETF Bank of Japan. Sampel 15 Desember 2010-akhir 2020 mencakup 668 intervensi; pembelian tipikal sekitar 0,01% kapitalisasi pasar. Sebelum Yield Curve Control (YCC), pembelian menaikkan yield JGB 10 tahun sekitar 1-1,5 bp dan tidak memberi dampak harga saham yang terdeteksi setelah hari pertama. Setelah YCC menahan yield 10 tahun sekitar 0%, respons yield menjadi mendekati nol dan harga saham naik sekitar 0,2-0,3% hingga beberapa hari. Interpretasi penulis: tekanan aliran dana diserap yield ketika suku bunga boleh bergerak, tetapi diserap harga saham ketika yield dipatok. |

**Kekuatan metodologi:** desain membandingkan hari ketika return TOPIX sesi pagi tepat di bawah vs tepat di atas ambang intervensi yang diestimasi, sehingga lebih dekat ke variasi kuasi-acak daripada regresi korelasi biasa. Diskontinuitas probabilitas intervensi sangat kuat (lonjakan 86,4 poin persentase; statistik instrumen jauh di atas ambang weak-instrument), tidak ditemukan penumpukan observasi di sekitar cutoff, pre-trend, atau pola placebo yang mendukung penjelasan alternatif. Hasil juga tahan terhadap perubahan bandwidth, polinomial, kontrol intervensi/return/yield sebelumnya, serta penghapusan minggu perubahan cutoff.

**Batas penerapan:** estimasi adalah efek lokal di sekitar cutoff kebijakan, bukan efek universal setiap pembelian atau pembelian berukuran jauh lebih besar. Perbandingan sebelum/sesudah YCC bukan eksperimen acak atas YCC; rezim pasar lain juga berubah, walau penulis mengulang estimasi pada jendela satu tahun dan subsampel lebih halus. Mekanisme general-equilibrium konsisten dengan hasil, tetapi bukan satu-satunya mekanisme yang terbukti secara langsung. Sampel hanya Jepang 2010-2020, dengan bank sentral membeli ETF secara langsung; hasil tidak boleh dipindahkan otomatis ke QE obligasi, negara lain, atau kondisi kebijakan sekarang. Paper juga masih berstatus NBER working paper dan belum peer-reviewed.

**Implikasi untuk Daun Merah:** berguna sebagai prinsip konteks lintas-aset: dampak intervensi tidak cukup dibaca dari besar aliran dana; perlu ditanya instrumen harga mana yang masih boleh menyesuaikan dalam rezim kebijakan. Namun paper tidak menguji USD/JPY, CHF/JPY, nilai tukar, atau strategi entry, sehingga tidak boleh menjadi driver arah, gate, atau rule auto-entry. Tidak ada perubahan kode/prompt yang dibenarkan. Jika berita pembelian ETF BoJ atau kebijakan pengendalian yield muncul, temuan ini hanya boleh dipakai sebagai konteks penjelas hubungan TOPIX-JGB dan harus dipadukan dengan kebijakan BoJ serta data pasar saat kejadian, bukan dijadikan pola historis permanen.

**Batas penerapan ke Federal Reserve (verifikasi 2026-10-16):** mekanisme umum "yield dibatasi -> harga aset lain menyerap lebih banyak tekanan pelonggaran" masuk akal juga untuk AS, tetapi eksperimen Fukui-Yagasaki tidak dapat dipindahkan langsung. Dalam kewenangan operasi pasar terbuka normal, aset yang dibeli Fed terbatas pada US Treasury, utang GSE, dan agency/GSE MBS, bukan ETF saham; pembelian aset Fed bekerja tidak langsung melalui penurunan yield sasaran, premi jangka/risiko, dan *portfolio rebalancing*. Fed pernah mengkaji *yield caps or targets* pada 2020 dan pernah mematok yield pada era Perang Dunia II, tetapi daftar alat kebijakan dan neraca resmi 2026 tidak menunjukkan program YCC aktif bergaya BoJ atau pembelian saham langsung. Karena itu, kombinasi hipotetis QE/YCC Fed memang cenderung menopang valuasi saham melalui discount rate lebih rendah, tetapi besar efek, durasi, dan respons USD tidak boleh diambil dari angka Jepang. Sumber resmi: [Fed Monetary Policy Tools](https://www.federalreserve.gov/monetarypolicy/bsd-monetary-policy-tools-201708.htm), [FOMC Minutes June 2020 tentang yield caps/targets](https://www.federalreserve.gov/monetarypolicy/fomcminutes20200610.htm), [Fed balance sheet May 2026](https://www.federalreserve.gov/monetarypolicy/May-2026-Federal-Reserve-Balance-Sheet-Developments.htm).

**Status historis terbaru YCC (dicek 2026-10-16):** BoJ menjalankan YCC atas JGB 10 tahun sejak September 2016 dan resmi mengakhirinya pada Maret 2024; RBA menargetkan yield obligasi pemerintah Australia 3 tahun sejak Maret 2020 (awal 0,25%, lalu 0,10%) dan menghentikannya pada 2 November 2021. Fed terakhir menjalankan pematokan kurva yield secara luas pada 1942-1951 (Treasury bills 3/8% dan Treasury bonds jangka panjang 2,5%); FOMC mengkaji YCC pada 2020 tetapi tidak mengadopsinya. Jadi pada 16 Oktober 2026 tidak ada YCC eksplisit aktif di antara Fed, BoJ, dan RBA; pembelian obligasi/QE tanpa janji mempertahankan satu yield tertentu bukan "mengunci obligasi". Sumber resmi: [BoJ perubahan kerangka Maret 2024](https://www.boj.or.jp/en/mopo/outlook/gor2404b.pdf), [RBA Review of the Yield Target](https://www.rba.gov.au/monetary-policy/reviews/yield-target/), [Fed 1942-1951](https://www.federalreserve.gov/monetarypolicy/files/FOMC20030618memo01.pdf).

---

## 18. Trend teknikal dan positioning FX untuk tabel Smart Bias (Scopus + verifikasi primer, 2026-10-23)

Pencarian metadata dilakukan langsung melalui Scopus API proyek: 145 hasil Trend/technical FX, 26 hasil positioning/order-flow FX setelah query judul diperketat, 6 hasil retail FX, dan 2 hasil yang secara eksplisit menguji COT pada currency futures. Scopus dipakai untuk discovery/indeks; isi setiap paper di bawah diverifikasi lagi melalui publisher, BIS, atau repositori institusi. Jumlah sitasi bersifat snapshot Scopus 23 Oktober 2026 dan tidak dipakai sebagai ukuran kebenaran.

| Paper | Tipe | Temuan inti dan batas penerapan |
|---|---|---|
| [Moskowitz, Ooi & Pedersen (2012), *Journal of Financial Economics* 104(2), 228–250, “Time series momentum”](https://doi.org/10.1016/j.jfineco.2011.11.003) | Method | Menemukan persistensi return 1–12 bulan pada 58 futures likuid termasuk mata uang. Mendukung keberadaan momentum pada horizon bulanan, tetapi tidak menguji formula EMA/ATR Prime atau tabel bias currency mingguan. |
| [Menkhoff, Sarno, Schmeling & Schrimpf (2012), *Journal of Financial Economics* 106(3), 660–684, “Currency momentum strategies”](https://www.bis.org/publ/work366.pdf) | Method/Constraint | Menemukan spread return currency momentum yang signifikan, tetapi sebagian dijelaskan biaya transaksi dan dibatasi kesulitan arbitrase. Cross-sectional momentum ini juga berbeda dari benchmark technical trading rules; tidak boleh dianggap bukti untuk satu aturan moving average. |
| [Neely, Weller & Ulrich (2009), *Journal of Financial and Quantitative Analysis* 44(2), 467–488, “The Adaptive Markets Hypothesis: Evidence from the Foreign Exchange Market”](https://www.cambridge.org/core/journals/journal-of-financial-and-quantitative-analysis/article/abs/adaptive-markets-hypothesis-evidence-from-the-foreign-exchange-market/9D336CDCA83233819EB5CDD0F4BC0DAA) | Constraint | Uji out-of-sample menemukan excess return aturan filter/moving average pada 1970-an–1980-an nyata, tetapi peluang tersebut hilang pada awal 1990-an. Edge teknikal berubah menurut waktu. |
| [Hsu, Taylor & Wang (2016), *Journal of International Economics* 102, 188–208, “Technical trading: Is it still beating the foreign exchange market?”](https://www.sciencedirect.com/science/article/pii/S0022199616300472) | Method/Constraint | Menguji lebih dari 21.000 aturan pada 30 mata uang selama 45 tahun dengan koreksi data-snooping dan validasi out-of-sample. Sebagian aturan/currency/periode profitable, tetapi hasilnya bervariasi lintas waktu dan kelompok pasar—mendukung penggunaan Trend sebagai konfirmasi regime-dependent, bukan suara universal. |
| [Huang, Li, Wang & Zhou (2020), *Journal of Financial Economics* 135(3), 774–794, “Time series momentum: Is it there?”](https://www.sciencedirect.com/science/article/pii/S0304405X19301953) | Constraint | Replikasi/penilaian ulang menemukan bukti time-series momentum asset-by-asset lemah, baik in-sample maupun out-of-sample; profit strategi tidak otomatis membuktikan return predictability. |
| [Dahlquist & Hasseltoft (2020), *Journal of Financial Economics* 136(1), 152–167, “Economic momentum and currency returns”](https://doi.org/10.1016/j.jfineco.2019.09.002) | Method | Tren fundamental aktivitas ekonomi dan inflasi lintas negara memprediksi currency returns dan berbeda dari price momentum. Mendukung core `Growth`/`Inflation` berbasis tren beberapa observasi, bukan menjadikan trend harga sebagai suara setara. |
| [Menkhoff, Sarno, Schmeling & Schrimpf (2016), *Journal of Finance* 71(2), 601–634, “Information Flows in Foreign Exchange Markets: Dissecting Customer Currency Trades”](https://onlinelibrary.wiley.com/doi/10.1111/jofi.12378) | Method | Order flow customer informatif, tetapi kemampuan prediksi, gaya trading, dan exposure berbeda tajam antarsegmen; investment-manager flow paling kuat pada dataset dealer tersebut. Melarang pencampuran semua pelaku menjadi satu positioning vote. |
| [Wang (2002), *Journal of Futures Markets* 22(5), 427–450, “The Effect of Net Positions by Type of Trader on Volatility in Foreign Currency Futures Markets”](https://onlinelibrary.wiley.com/doi/abs/10.1002/fut.10021) | Constraint | Pada enam currency futures dan COT mingguan, shock posisi speculator/small trader berkaitan positif dengan volatilitas, sedangkan shock hedger berkaitan negatif. Paper membahas volatilitas, bukan aturan arah bullish/bearish universal. |
| [Chen, Gau & Liao (2016), *Review of Quantitative Finance and Accounting* 46(4), 793–818, “Trading activities and price discovery in foreign currency futures markets”](https://doi.org/10.1007/s11156-014-0486-9) | Method/Constraint | Pada EUR–USD dan JPY–USD, information share futures meningkat bersama posisi speculator yang expected, tetapi tidak terkait shock posisi speculator; posisi hedger berkaitan negatif dengan kontribusi price discovery. Cakupan dua pair dan target price-discovery tidak membenarkan panah COT universal. |
| [Nolte & Nolte (2016), *European Journal of Finance* 22(2), 80–104, “The information content of retail investors’ order flow”](https://www.tandfonline.com/doi/abs/10.1080/1351847X.2014.963633) | Method | Sekitar 2.000 akun retail OANDA secara agregat mengandung informasi untuk forecast FX jangka pendek out-of-sample. Retail tidak selalu pure noise dan tidak boleh otomatis dibalik. |
| [Kaourma et al. (2025), *Journal of International Financial Markets, Institutions and Money* 101, 102146, “News and intraday retail investor order flow in foreign exchange markets”](https://www.sciencedirect.com/science/article/pii/S1042443125000368) | Method/Constraint | Sekitar 5 juta trade dari ±15.000 trader EUR/USD satu firma Eropa (2014–2016) menunjukkan perilaku contrarian setelah kejutan makro; strategi sisi berlawanan retail dilaporkan positif pada holding 4–20 jam. Hasilnya spesifik venue, pair, periode, dan horizon—tidak meniadakan temuan Nolte serta tidak membenarkan pembalikan retail universal. |

**Implikasi untuk tabel Smart Bias:** `Trend` boleh menjadi lapis konfirmasi dengan fallback Prime yang diuji, bukan penentu arah inti. `Positioning` harus menyimpan sumber, jenis pelaku, horizon, perubahan/extreme, dan konflik; COT institusi dan retail tidak dijumlah mentah. Jika komponen tidak searah atau sampel tidak cukup, tampilkan `mixed`/`—`. Bukti akademik tidak menyediakan formula Academy untuk menggabungkan semuanya menjadi satu panah.

## 19. Standardized macroeconomic surprise untuk Growth/Inflation (verifikasi primer, 2026-10-25)

| Dokumen | Tipe | Temuan inti dan batas penerapan |
|---|---|---|
| [Scotti (2016), “Surprise and Uncertainty Indexes: Real-Time Aggregation of Real-Activity Macro-Surprises,” Journal of Monetary Economics; versi Fed IFDP 1093](https://www.federalreserve.gov/pubs/ifdp/2013/1093/ifdp1093.htm) | Method | Mengagregasi surprise rilis aktivitas secara real time setelah menstandardisasi error terhadap ekspektasi survei. Mendukung continuous standardized surprise, bukan voting beat/miss. Bobot/indikator paper tidak otomatis menjadi formula delapan currency Daun Merah. |
| [Federal Reserve, “Macroeconomic News and Stock Prices Over the FOMC Cycle” (2020)](https://www.federalreserve.gov/econres/notes/feds-notes/macroeconomic-news-and-stock-prices-over-the-fomc-cycle-20201014.html) | Method | Mendefinisikan surprise sebagai realisasi dikurangi median forecast, lalu diskalakan dengan simpangan baku historis forecast error. Aplikasinya pada return saham/FOMC, bukan bukti prediksi FX tabel ini. |
| [ECB Research Bulletin, “What determines the impact of macroeconomic news on asset markets?” (2017)](https://www.ecb.europa.eu/press/research-publications/resbull/2017/html/ecb.rb170725.en.html) | Method/Constraint | Surprise diukur sebagai nilai rilis dikurangi ekspektasi survei lalu dibagi simpangan baku seri surprise. Dampak aset bergantung karakter berita dan kondisi ekonomi; pilihan horizon/decay tabel tetap perlu sensitivity test. |
| [Chaboud et al. (2004), “The High-Frequency Effects of U.S. Macroeconomic Data Releases on Prices and Trading Activity in the Global Interdealer Foreign Exchange Market,” Fed IFDP 823](https://www.federalreserve.gov/pubs/ifdp/2004/823/ifdp823.htm) | Method/Constraint | Komponen tak terduga rilis berkaitan dengan respons FX yang sangat cepat. Bukti reaksi sekitar pengumuman tidak membuktikan bahwa rerata surprise 180 hari memprediksi return minggu berikutnya; horizon aplikasi harus diuji tersendiri. Diverifikasi ulang 2026-11-06, audit S452. |
| [Emre Yoldas (2024), “Monetary Policy and Exchange Rates during the Global Tightening,” FEDS Notes, 10 Mei](https://www.federalreserve.gov/econres/notes/feds-notes/monetary-policy-and-exchange-rates-during-the-global-tightening-20240510.html) | Constraint | Perubahan ekspektasi kebijakan relatif berkorelasi dengan FX negara maju tetapi daya penjelas terbatas; risk appetite juga berperan. Label hawkish absolut dari AI bukan pengganti langsung ukuran surprise/path relatif. Diverifikasi 2026-11-06, audit S452. |
| [CFTC, Traders in Financial Futures Explanatory Notes](https://www.cftc.gov/sites/default/files/idc/groups/public/%40commitmentsoftraders/documents/file/tfmexplanatorynotes.pdf) | Constraint | Kategori TFF mengklasifikasikan jenis trader, bukan tujuan tiap trade; posisi Leveraged Funds dapat mencakup hedging OTC. Karena itu arah net adalah konteks positioning, bukan sinyal harga mandiri. |
| [CFTC, “Characteristics of U.S. Futures Trading: Evidence from the Traders in Financial Futures Report” (2023)](https://www.cftc.gov/system/files/2023/09/1694718044/FX%20white%20paper%2009.07.2023_ada.pdf) | Method/Constraint | Leveraged Funds lebih aktif mengubah posisi pada horizon pendek, sedangkan Asset Manager lebih stabil dan terkait pengelolaan exposure. Mendukung pemisahan arah taktis vs konteks struktural, bukan penjumlahan dua kategori. |

**Implikasi untuk Daun Merah:** Growth/Inflation memakai standardized forecast error per seri dengan no-look-ahead, lalu deduplikasi family dan sensitivity test. Minimum 12, winsor ±3, serta half-life 30/45/60/90 hari adalah guard implementasi yang transparan, bukan angka yang diklaim berasal langsung dari paper. CFTC dipakai sebagai positioning context; tidak ada paper di atas yang membuktikan panah CFTC universal atau profit strategi.

---

## 20. Skor fundamental kuantitatif dan prediksi FX — akademik, bank, pengelola investasi (2026-11-06)

**Batas scope sejak keputusan user S454 (7 Nov):** rujukan bagian ini membantu definisi/validasi indikator; Dashboard diarahkan ke bias fundamental kualitatif ala Academy, bukan implementasi model forecasting/probabilitas. Untuk makna data kondisi, sumber primer tambahan: [S&P Global PMI FAQ](https://www.spglobal.com/market-intelligence/en/solutions/products/resources/pmi-faq) menjelaskan indeks difusi dan batas 50; [BLS, perbedaan PPI personal consumption dan CPI](https://www.bls.gov/ppi/methodology-reports/comparing-the-producer-price-index-for-personal-consumption-with-the-us-all-items-cpi-for-all-urban-consumers.htm) menjelaskan perbedaan cakupan/konsep sehingga arah keduanya tidak selalu sama. Keduanya diperiksa 7 Nov. Sumber ini membenarkan pemisahan arti, bukan mengesahkan bobot/aturan bias tertentu.

| Sumber primer | Tipe | Metode/temuan dan batas penggunaan |
|---|---|---|
| [Colacito, Riddiough & Sarno (2020), “Business cycles and currency returns”, Journal of Financial Economics 137(3), 659–678, DOI 10.1016/j.jfineco.2020.04.005; manuskrip repositori Cambridge](https://api.repository.cam.ac.uk/server/api/core/bitstreams/a3531904-83e7-47ef-aac8-560c1e4b798c/content) | Method/Application | Posisi siklus ekonomi relatif terhadap AS dari industrial production/output gap digunakan untuk portfolio FX bulanan. Bagian real-time memakai vintage dan estimasi rekursif; hasil long–short setelah biaya dalam sampelnya tetap positif. Bukan GDP actual-vs-consensus, bukan validasi delapan panah weekly. Metadata DOI dikonfirmasi Scopus; teks institusi dibaca. |
| [Dahlquist & Hasseltoft (2020), “Economic momentum and currency returns”, Journal of Financial Economics 136(1), 152–167, DOI 10.1016/j.jfineco.2019.09.002](https://doi.org/10.1016/j.jfineco.2019.09.002) | Method/Application | Tren variabel aktivitas/inflasi menjadi dasar ranking kuat–lemah antar-currency, dengan pembandingan terhadap carry/momentum/value. Metadata final/abstrak publisher diverifikasi dan dicocokkan Scopus; halaman full publisher 403 saat open. [Versi working paper institusi 2017](https://research.hhs.se/esploro/outputs/workingPaper/Economic-Momentum-and-Currency-Returns/991001480447606056) berbeda vintage; jangan menyamakan Sharpe versi awal dengan versi jurnal atau mengklaim replikasi penuh. |
| [Dal Bianco, Camacho & Pérez-Quiros (2012), “Short-run forecasting of the euro-dollar exchange rate with economic fundamentals”, JIMF 31(2), 377–396, DOI 10.1016/j.jimonfin.2011.11.018; BBVA WP 12/01](https://www.bbvaresearch.com/wp-content/uploads/mult/WP_1201_tcm348-284265.pdf) | Method/Application/Constraint | Model faktor/state-space mencampur frekuensi data untuk EUR/USD dan menguji horizon satu sampai empat minggu melawan random walk. Faktor mencakup forward FX dan diferensial ekonomi; tidak sekadar voting headline. Penulis menaruh penggunaan vintage real-time sebagai pengembangan berikutnya (kesimpulan hlm.18), sehingga out-of-sample di sini tidak identik dengan backtest vintage bebas revisi. Hanya satu pair dan sampel lama. |
| [Brooks (2017), AQR, “A Half Century of Macro Momentum”](https://www.aqr.com/-/media/AQR/Documents/Insights/White-Papers/A-Half-Century-of-Macro-Momentum.pdf) | Method/Application | Metode lintas-aset menggabungkan perubahan forecast growth/inflasi, perdagangan, kebijakan dan risk sentiment, dengan penyesuaian risiko serta portofolio relatif/directional. Ukuran tren banyak memakai perubahan satu tahun; simulasi hasil bulanan, hipotetis, sebelum biaya. Dokumentasi praktik investasi, bukan bukti formula weekly atau performa live hedge fund tertentu. PDF metodologi dibaca. |
| [Brooks, Ooi, Feilbogen & Akant (2023), AQR, “Economic Trend”](https://www.aqr.com/Insights/Research/White-Papers/Economic-Trend) | Method/Application | Pembaruan kerangka tren ekonomi lintas saham/obligasi/currency/komoditas dengan hubungan terhadap price trend. Identitas dan ringkasan resmi dibaca; URL PDF yang terindeks mengarah ke 404 sehingga rincian numerik hasilnya tidak dijadikan dasar rekomendasi. Bukan pengujian independen dan tidak menetapkan bobot tabel Daun Merah. |
| [Macrosynergy (2025), “Global FX management with systematic macro scores”](https://macrosynergy.com/research/global-fx-management-a-systematic-macro-view/) | Method/Application | Contoh scorecard bertingkat indikator → konsep → tema, normalized point-in-time, relatif ke base currency, disertai notebook. Empiris membandingkan skor akhir bulan dengan FX forward return bulan berikutnya. Berguna untuk hierarki dan drill-down; bukan bukti weekly. Dataset JPMaQS/DataQuery berakses terbatas; halaman/Notebook publik tidak berarti seluruh data terkini gratis. |
| [Elena Sueppel & Ralph Sueppel (2026), Macrosynergy, “Systematic FX trading with point-in-time GDP growth estimates”](https://macrosynergy.com/research/systematic-fx-trading-with-point-in-time-gdp-growth-estimates/) | Method/Application/Constraint | Nowcast aktivitas dari vintage rilis, seleksi indikator/estimasi berdasarkan informasi terdahulu, growth relatif dan trade-balance adjustment untuk FX forwards. Akurasi arah bulanan yang dilaporkan banyak spesifikasi sekitar 51–53%; signifikansi statistik tinggi bukan persentase arah benar yang sama. Simulasi naïve mengabaikan transaction costs/compounding; belum direplikasi di proyek. |
| [Franklin, Woldum, Wood & Parsons (2018), Bank Underground, “Stirred, not shaken: how market interest rates have been reacting to economic data surprises”](https://bankunderground.co.uk/2018/01/23/stirred-not-shaken-how-market-interest-rates-have-been-reacting-to-economic-data-surprises/) | Method/Constraint | Seleksi/pembobotan sekitar 140 surprise series memakai LASSO dan pembanding; target adalah perubahan yield pemerintah tenor tiga tahun. Relevan untuk pembobotan yang terkait target dan sensitivitas lintas negara, tidak memvalidasi bobot FX. Blog staf BoE, bukan kebijakan resmi bank sentral. |
| [Filippou, Rapach, Taylor & Zhou (2026), “Economic Fundamentals and Short-Run Exchange Rate Prediction: A Machine-Learning Perspective”, JFQA First View, 4 Nov, DOI 10.1017/S0022109026103391](https://doi.org/10.1017/S0022109026103391) | Method/Application/Constraint | Panel sepuluh ekonomi maju, karakteristik relatif AS dan interaksi kondisi finansial global; estimasi ENet/DNN rekursif dan forecast bulanan out-of-sample. Efek fundamental bervariasi bersama keadaan pasar. Artikel open-access diperiksa ke publisher; baru terbit bukan berarti sudah direplikasi independen. Bukan hasil weekly atau izin menganggap ML otomatis unggul. |
| [Bortnikova, Bajzik & Kocenda (2026), “Macroeconomic News and Exchange Rates: A Meta-Analysis of Event Studies”, Journal of Economic Surveys, DOI 10.1111/joes.70159](https://onlinelibrary.wiley.com/doi/10.1111/joes.70159) | Constraint | Abstrak publisher: sintesis 985 estimasi dari 31 studi menemukan indikasi publication selection; efek rata-rata terkoreksi mendekati nol, dengan heterogenitas metode/window/surprise. Metadata Scopus cocok; coverDate Scopus 1 Jan bukan tanggal terbit online publisher 7 Sep. Abstrak/metadata diperiksa, full text tidak diklaim dibaca. Tidak membuktikan semua sinyal makro sia-sia. |
| [Graham Capital Management, “Quantitative Strategies / Graham Quant Macro”](https://www.grahamcapital.com/quantitative/) | Constraint/Application | Halaman resmi mendeskripsikan gabungan fundamental dan price-based strategies lintas regime. Tidak mempublikasikan parameter/daftar sinyal/hasil uji yang cukup untuk menyalin formula; detail diarahkan login. Contoh keberadaan praktik industri, bukan bukti bobot optimal dashboard. |
| [Jamali & Yamani (2019), “Out-of-sample exchange rate predictability in emerging markets: Fundamentals versus technical analysis”, Journal of International Financial Markets, Institutions and Money 61, 241–263, DOI 10.1016/j.intfin.2019.04.002](https://doi.org/10.1016/j.intfin.2019.04.002) | Method/Application | Pada 14 mata uang emerging market, gabungan ramalan Taylor rule (fundamental) + momentum menghasilkan return bersih dan risk-adjusted terbesar dalam strategi sign-forecast. Mendukung kombinasi bias fundamental + entry momentum, bukan salah satu saja. Batas: horizon bulanan, mata uang EM, bukan intraday FX majors. Abstrak diverifikasi publisher; metadata Crossref cocok. |
| [Kuryłek (2026), “Breaking the short-term myth for technical analysis in currency markets”, Soft Computing, DOI 10.1007/s00500-026-11520-7](https://link.springer.com/article/10.1007/s00500-026-11520-7) | Method/Constraint | Open access; XGBoost + 750 varian indikator teknikal pada 6 pair vs USD, horizon 5–120 hari, 2020–2023. Klaim edge teknikal di horizon panjang (120 hari, EUR/GBP AUC 95–98%, return 12–14% vs buy-hold). Peringatan: analisis pihak ketiga menunjukkan AUC-return tidak konsisten dan hasil sangat sensitif biaya (~84 trade/tahun implikasi); out-of-sample hanya 2022–2023. Jangan diimpor sebagai bukti horizon panjang tanpa uji biaya sendiri. |
| [Liu (2026), “How to maximize momentum returns in foreign exchange markets?”, Journal of International Money and Finance, DOI 10.1016/j.jimonfin.2026.103566](https://doi.org/10.1016/j.jimonfin.2026.103566) | Method | Literasi currency momentum FX masih aktif; hanya metadata Crossref/Scopus terverifikasi, abstrak publisher tidak terbuka. |
| [Iwanaga & Sakemoto (2025), “Conditional currency momentum portfolios”, International Review of Financial Analysis, DOI 10.1016/j.irfa.2025.103964](https://doi.org/10.1016/j.irfa.2025.103964) | Method | Momentum mata uang bersifat kondisional — kinerja bergantung kondisi/filtrasi pasar, sejalan pendekatan konteks-dulu Entry_Trade. Hanya metadata Crossref/Scopus terverifikasi. |
| [Iwanaga (2026), “State-dependent cross-momentum in currency markets”, Applied Economics Letters, DOI 10.1080/13504851.2026.2725150](https://doi.org/10.1080/13504851.2026.2725150) | Method | Cross-momentum mata uang state-dependent; hanya metadata Crossref/Scopus terverifikasi. |
| [Grobys & Haga (2017), “Are momentum crashes pervasive regardless of strategy? Evidence from the foreign exchange market”, Applied Economics Letters, DOI 10.1080/13504851.2017.1287852](https://doi.org/10.1080/13504851.2017.1287852) | Constraint | Momentum FX mengalami crash (pembalikan mendadak) lintas strategi — mendukung keharusan stop dan gate risiko, bukan entry telanjang. Hanya metadata Crossref/Scopus terverifikasi. |

**Implikasi untuk Dashboard:** literatur mendukung penelitian kondisi/momentum ekonomi relatif, ekspektasi kebijakan, point-in-time dan hierarki skor. Bukti positif bulanan/portfolio dan bukti negatif/heterogen event study harus dibaca bersama. Jangan mengubahnya menjadi klaim akurasi mingguan tinggi, mengimpor Sharpe atau bobot antarpaper, menyamakan return forwards (termasuk carry) dengan perubahan spot, atau memasukkan sinyal harga ke kolom fundamental tanpa label. Tetap satu ringkasan weekly dengan rincian sumber/horizon; formula kandidat perlu dibandingkan pada data/horizon proyek sebelum mengganti runtime.

## 21. Kredit bank global dan nilai tukar negara berkembang

| Paper | Tipe | Temuan inti |
|---|---|---|
| [Luis Rodrigo Arnabal, Santiago Camara & Cecilia Dassatti, *Global Banks’ Spillovers to Emerging Markets*](https://www.bcu.gub.uy/Estadisticas-e-Indicadores/Documentos%20de%20Trabajo/12.2025.pdf), Banco Central del Uruguay, Working Paper 012-2025, versi PDF tersedia online 17 Maret 2026 | Method/Constraint | Studi memisahkan kejutan penawaran kredit dari permintaan dengan reaksi saham bank AS di sekitar laporan laba dan pergerakan *excess bond premium* (§2.2). Untuk panel 18 negara berkembang pada 2002Q3–2019Q4, kejutan positif diikuti apresiasi awal mata uang lokal terhadap USD, penurunan spread obligasi negara berkembang, serta kenaikan pendanaan lintas batas dan kredit domestik (§3, Gambar 2–4). Indonesia tercakup selama 70 kuartal (Tabel 3). Bukti level bank dan perusahaan berasal dari Uruguay (§4). |

**Implikasi untuk Daun Merah.** Berguna untuk menafsirkan kondisi kredit global. Hasil kurs berasal dari estimasi panel kuartalan dan tidak memberikan estimasi tersendiri untuk IDR, pair mayor, atau horizon intraday. Hubungan dengan indeks dolar luas pada Gambar 1 adalah korelasi deskriptif. Lihat [catatan riset penerapan](daun_merah_riset.md#2026-11-30-kredit-bank-global-sebagai-konteks-risk-regime).

## Konfluensi level: sumber dan batasnya (diverifikasi 1 Desember 2026)

| Paper | Tipe | Temuan inti |
|---|---|---|
| [Carol Osler (2000), "Support for Resistance: Technical Analysis and Intraday Exchange Rates", FRBNY Economic Policy Review 6(2)](https://www.newyorkfed.org/research/epr/00v06n2/0007osle.html) | Method/Constraint | Menguji level support/resistance yang dijual enam firma FX, dibandingkan dengan level artifisial. Level tersebut membantu memprediksi interupsi tren intraday, tetapi kekuatannya berbeda antar pair dan antar firma. Level yang **disetujui dua firma atau lebih** dibandingkan terpisah dengan level dari satu firma. |
| [Carol L. Osler (2003), "Currency Orders and Exchange Rate Dynamics: An Explanation for the Predictive Success of Technical Analysis", Journal of Finance 58(5), 1791-1819](https://onlinelibrary.wiley.com/doi/full/10.1111/1540-6261.00588) | Method/Application | Data order stop-loss dan take-profit satu bank besar: order TP mengelompok di angka bulat, order SL mengelompok sedikit di luar angka bulat. Ini menjelaskan kenapa harga bisa berbalik di level dan bergerak cepat setelah level ditembus. |

**Implikasi untuk Daun Merah.** Literatur mendukung **adanya** efek level dan mendukung gagasan bahwa banyak sumber yang setuju lebih baik daripada satu sumber — itu dasar paling dekat untuk fitur zona konfluensi. Yang tidak didukung literatur: bobot spesifik proyek (toleransi `0,35x ATR`, tambahan `+0,25` per sentuhan, expiry `0,5`, batas 3 zona) dan klaim bahwa zona berskor lebih tinggi lebih sering ditahan. Backtest internal sendiri belum menemukan beda signifikan (permutation p=1,000; Wilcoxon p=0,891 pada 2026-07-22), dengan n kontrol hanya 7 sentuh. Karena itu hasil literature ini dipakai sebagai alasan fitur **ada**, bukan sebagai bukti bobotnya benar. Catatan audit: `daun_merah_riset.md` entri 1 Desember 2026.

## 22. Pembacaan nada kebijakan moneter dan reaksi FX

| Paper | Tipe | Temuan inti |
|---|---|---|
| [Xu dan Vilán (2026), *Assessing Monetary Policy Globally*, FEDS Notes](https://www.federalreserve.gov/econres/notes/feds-notes/assessing-monetary-policy-globally-evidence-from-llms-and-semi-structural-models-20261009.html) | Method | Korpus pidato BIS 1996–2025 yang sama menghasilkan korelasi global 0,49 ketika dinilai dengan kamus bidang moneter dan Claude Haiku 4.5. Pergeseran nada kadang mendahului perubahan sikap yang tersirat dari data ekonomi. |
| [Rutkowska dan Szyszko (2024), *Dictionary-based sentiment analysis of monetary policy communication*, Quality & Quantity 58, 5421–5444](https://link.springer.com/article/10.1007/s11135-024-01896-9) | Method | Empat kamus dibandingkan. Pilihan kamus dan konteks ekonomi perlu diuji karena pembacaan dapat berubah menurut teks acuan dan negara. |
| [Acosta, Ajello, Bauer, Loria dan Miranda-Agrippino (2025, revisi 2026), *Financial Market Effects of FOMC Communication*, FRBSF WP 2025-30](https://www.frbsf.org/research-and-insights/publications/working-papers/2025/12/financial-market-effects-of-fomc-communication-evidence-from-a-new-event-study-database/) | Application | Dataset USMPD mencatat perubahan harga dan ekspektasi bunga pada jendela pernyataan, konferensi pers, gabungan keduanya, dan risalah. Penulis menemukan konferensi pers merupakan sumber penting berita kebijakan dalam sampel modernnya. |

**Implikasi untuk Daun Merah.** Bandingkan kamus frasa dan AI memakai dokumen sama serta contoh yang menguji negasi, syarat dan atribusi. Pisahkan akurasi membaca nada dari nilai tambah terhadap konsensus. Uji reaksi kurs dan ekspektasi suku bunga pada jendela yang sama, dengan identitas serta waktu sumber tercatat.

## Cara pakai file ini

Sebelum memulai riset/fitur makro baru di Daun Merah:

1. Cek tabel di atas — apakah topiknya sudah ada constraint paper yang relevan?
2. Kalau ada dan constraint-nya negatif (seperti Klein untuk NFP), pertimbangkan pivot tujuan dari "prediksi/edge" ke "assessment kontekstual" (pola nowcasting §3) SEBELUM investasi waktu riset besar.
3. Kalau menambah paper baru ke file ini: verifikasi dulu via web search terhadap sumber primer, jangan salin mentah dari LLM lain tanpa cek.

## Rujukan silang

### Dokumen contoh riset institusi untuk panel pandangan FX — diverifikasi 6 November 2026

Dokumen berikut adalah bukti struktur/sumber pandangan, bukan penelitian yang memvalidasi profit atau win-rate. Rekomendasi integrasi dan status akses ada di vendor; eksperimen desain ada di riset.

| Dokumen primer | Tipe | Temuan inti dan batas |
|---|---|---|
| [UOB, Monthly FX & Rates Strategy, 6 Nov 2026](https://www.uobgroup.com/assets/web-resources/research/pdf/FXRM_261106.pdf), Heng Koon How, Peter Chia, Quek Ser Leang | Application/Constraint | 24 halaman, strategi FX/rates dan target 4Q26–3Q27; bukan forecast pekan. Tabel FX halaman 23 tidak memuat CAD. Identitas file/hash dan review visual disimpan dalam riset |
| [UOB, FX Insights, 6 Nov 2026](https://www.uobgroup.com/assets/web-resources/research/pdf/FXI_261106.pdf) | Application/Constraint | 15 halaman, 24h/1–3 weeks/1–3 months dipisahkan; momentum/level merupakan technical view. Konflik angka USD/CHF antarhalaman perlu QC sebelum memakai klaim |
| [UOB, Weekly Outlook, 6 Nov 2026, untuk 9–13 Nov](https://www.uobgroup.com/assets/web-resources/research/pdf/WO_261106.pdf) | Application/Constraint | 5 halaman agenda dan perkiraan rilis/speaker; bukan voting bullish/bearish mata uang. Forecast indikator belum dirilis tidak boleh menjadi actual dalam indeks surprise |
| [HSBC Global Research, FX Navigator Monthly pada Currency Zone, 23 Okt 2026](https://www.currencyzone.hsbc.com/) | Application | Definisi panah pair coming weeks, current vs previous month, narasi alasan dan pilihan delapan currency; contoh format stance terstruktur. USD = DXY; bukan angka probabilitas atau forecast pekan spesifik |
| [DBS Group Research, Macro Insights Weekly: Asia’s trade with China and the US, 27 Apr 2026](https://www.dbs.com/insightsdirect/api/s3/dbs-buffer/article_attachment/20260427/10-14-57_2604027_insights_weekly.pdf), bagian FX Philip Wee | Application | Bagian FX berbeda dari agenda/forecast makro dan tabel jangka panjang; membuktikan DBS menerbitkan riset weekly asli selain produk Sales. Sampel April bukan pandangan November |
| [TD Securities, Weekly FX Brief, 2–6 Nov 2026](https://www.tdsecurities.com/tds/document/tdfx-weekly-commercialbrief) | Application/Constraint | Komentar coming-week USD/CAD, rentang option-implied Week Ahead/Month Ahead, dan target kuartal dipisahkan. Range volatilitas bukan arah atau target expected return; label Internal/Interne perlu klarifikasi |
| [OCBC, FX Weekly: Firm, Not One-Way, 2 Nov 2026](https://www.ocbc.com/iwov-resources/sg/ocbc/gbc/pdf/FX%20Outlook/FX%20Ideas/FX%20Weekly%20110226.pdf), Sim Moh Siong dan Christopher Wong | Application/Constraint | Analisis FX/energi, kalender minggu dan forecast hingga 2027; publikasi weekly tidak menjadikan semua klaim ber-horizon satu minggu |

- [[nfp-causal-research-framework]] — memory: kill-gate NFP final, kenapa proyek itu STOP
- [[labour-market-assessment-pivot]] — memory: pivot ke nowcasting rule-based, sudah dieksekusi S154
- `daun_merah.md` Session 150-153 — detail teknis lengkap riset NFP (Klein sebagai constraint utama)


## Sumber primer definisi data ekonomi — verifikasi audit 11 September 2026

| Dokumen | Tipe | Temuan inti |
|---|---|---|
| Australian Bureau of Statistics (2026), [Consumer Price Index, Australia, July 2026](https://www.abs.gov.au/statistics/economy/price-indexes-and-inflation/consumer-price-index-australia/jul-2026), rilis 26 Agustus | Constraint | CPI 3.5% tahunan, 1.0% bulanan original, 0.6% bulanan seasonally adjusted; trimmed mean bulanan 0.5%. Angka tidak boleh ditukar antarperiode/definisi. |
| Reserve Bank of New Zealand (2026), [The official cash rate](https://www.rbnz.govt.nz/monetary-policy/about-monetary-policy/the-official-cash-rate), keputusan 2 September | Constraint | OCR dinaikkan 25bp ke 2.75%; angka 2.50% bukan hasil keputusan tersebut. Halaman dinamis, tanggal keputusan wajib dicatat. |
| Reserve Bank of Australia (2026), [Statement on Monetary Policy — August, Outlook](https://www.rba.gov.au/publications/smp/2026/aug/outlook.html) | Application | Publikasi kuartalan Agustus tersedia untuk memperbarui asumsi yang masih memakai Mei; pemilihan horizon/metrik harus dipertahankan eksplisit. |

**Implikasi untuk Daun Merah:** validasi key menyertakan periode dan varian; suku bunga dan tanggal keputusan harus satu provenance. Temuan implementasi di daun_merah.md S358; tabel ini sumber resmi, bukan laporan perbaikan.


## S359 ? Sumber proyeksi inflasi (diverifikasi 12 September 2026)

| Paper | Tipe | Temuan inti |
|---|---|---|
| [BoE/Savanta IAS August 2026](https://www.bankofengland.co.uk/inflation-attitudes-survey/2026/august-2026) | Data resmi | Ekspektasi satu tahun 3.2%; pergantian penyedia membatasi perbandingan Mei. |
| [RBA SoMP August 2026, Table 3.1](https://www.rba.gov.au/publications/smp/2026/aug/outlook.html) | Proyeksi resmi | Trimmed mean YoY Juni 2027: 3.0%. |
| [RBNZ MPS September 2026, Table 6.1](https://www.rbnz.govt.nz/monetary-policy/monetary-policy-statement/monetary-policy-statement-filtered-listing-page/2026/sep-0209/monetary-policy-statement-september-2026/web-version) | Proyeksi resmi | Headline CPI YoY Juni 2027: 2.6%. |

Implikasi untuk Daun Merah: sumber, horizon, tanggal rilis dan batas keterbandingan wajib ikut angka proksi real yield.


## Praktik pengendalian trading algoritmik (diverifikasi 12 September 2026)

| Paper | Tipe | Temuan inti |
|---|---|---|
| [FINRA Regulatory Notice 15-09](https://www.finra.org/rules-guidance/notices/15-09) | Panduan praktik, 2015 | Kesiapan sistem meliputi penilaian risiko, pengujian, validasi, supervisi, serta kontrol trading. |
| [CFTC: AI Trading Bots](https://www.cftc.gov/LearnAndProtect/AdvisoriesAndArticles/AITradingBots.html) | Advisory | Kemampuan AI dan otomatisasi tidak membuktikan prediksi pasar atau menjamin keuntungan. |

Implikasi untuk Daun Merah: kualitas kode/analisa, keselamatan eksekusi, dan bukti keuntungan harus dinilai terpisah. FINRA digunakan sebagai referensi praktik, bukan penetapan yurisdiksi hukum aplikasi. Penilaian khusus AATAS disimpan di professional_llm_trader/riset.md, entri 12 September 2026.


| Paper | Tipe | Temuan inti |
|---|---|---|
| [CFTC: Commodity Trading Systems Sold on the Internet](https://www.cftc.gov/LearnAndProtect/AdvisoriesAndArticles/fraudadv_tradingsystem.html) | Advisory, diverifikasi 12 September 2026 | Asumsi pengujian hipotetis dapat melebihkan atau meremehkan hasil pada kondisi pasar aktual. |

Implikasi untuk Daun Merah: ketepatan perhitungan dan kepatuhan workflow tidak membuktikan akurasi prediksi; evaluasi arah, timing dan hasil setelah biaya perlu dibedakan. Penilaian metodologi AATAS berada di professional_llm_trader/riset.md, entri 12 September 2026.


| Paper | Tipe | Temuan inti |
|---|---|---|
| [Bailey et al., The Probability of Backtest Overfitting](https://www.davidhbailey.com/dhbpapers/backtest-prob.pdf) | Paper metodologi, 2015 | Mencoba banyak konfigurasi pada data finansial yang sama meningkatkan false positive; penilaian representativitas backtest perlu memperhitungkan jumlah percobaan dan hasil out-of-sample. |

Implikasi untuk Daun Merah: setiap perubahan kebijakan AATAS harus dicatat sebagai eksperimen berversi dan dinilai pada keputusan forward yang terpisah. Ambang sampel internal bukan bukti mandiri bahwa strategi memiliki edge. Jalur pematangan AATAS dicatat di professional_llm_trader/riset.md, entri 12 September 2026.

## Mekanisme TP/SL, berita, dan validasi strategi (diverifikasi 20 September 2026)

| Paper | Tipe | Temuan inti |
|---|---|---|
| [Pavel G. Savor & Mungo Ivor Wilson, "How Much Do Investors Care About Macroeconomic Risk? Evidence from Scheduled Economic Announcements", manuskrip SSRN 1312091](https://papers.ssrn.com/sol3/papers.cfm?abstract_id=1312091) | Constraint/Application | Studi return saham menemukan perbedaan hasil pada hari pengumuman ekonomi. Batas penerapan: bukan pengujian blackout entry FX 24 jam, spread universal 3-5 kali, buffer ATR tertentu, atau time-stop 48 jam. Verifikasi identitas/judul/abstrak melalui halaman manuskrip penulis; tidak disamakan dengan paper generik berjudul "Macroeconomic News Drift". |
| [Andersen, Bollerslev, Diebold & Vega (2003), "Micro Effects of Macro Announcements: Real-Time Price Discovery in Foreign Exchange", American Economic Review 93(1), 38-62](https://public.econ.duke.edu/~boller/Published_Papers/aer_03.pdf) | Constraint/Method | Data FX, ekspektasi dan realisasi rilis menunjukkan surprise menghasilkan lonjakan harga; timing dan tanda berita memengaruhi respons. Arah makro yang sudah diketahui tidak setara dengan surprise baru. |
| [Yamada & Ito (2020), "Price Discovery and Liquidity Recovery: Forex Market Reactions to Macro Announcements", NBER WP27036; versi jurnal JIMF 120 (2022)](https://www.nber.org/papers/w27036) | Constraint/Method | Pada 20 tahun data EBS, perbaikan kecepatan price discovery tidak disertai tren perbaikan pemulihan likuiditas; keduanya merupakan ukuran berbeda. |
| [Carol L. Osler (2001), "Currency Orders and Exchange-Rate Dynamics: Explaining the Success of Technical Analysis", NY Fed SR125; Journal of Finance 58(5), 1791-1819 (2003)](https://www.newyorkfed.org/research/staff_reports/sr125.html) | Method/Application | Distribusi order bank membantu menjelaskan pembalikan di support/resistance serta percepatan setelah level ditembus; respons order TP dan SL berbeda. |
| [Carol L. Osler (2002), "Stop-Loss Orders and Price Cascades in Currency Markets", NY Fed SR150; JIMF 24(2), 219-241 (2005)](https://www.newyorkfed.org/research/staff_reports/sr150.html) | Constraint/Method | Stop berkelompok dapat mempercepat pergerakan melalui umpan balik positif; dampaknya lebih besar dan lebih lama daripada TP, umumnya signifikan dalam hitungan jam, bukan hari. |
| [Kaminski & Lo (2014), "When do stop-loss rules stop losses?", Journal of Financial Markets 18, 234-254](https://dspace.mit.edu/entities/publication/bb69ca4b-0cdc-487f-831d-63b2e84fafee) | Constraint/Method | Kebijakan stop pada exposure portofolio mempunyai manfaat yang bergantung konteks; tidak menetapkan SL intraday universal. Batas cakupan dan koreksi entri lama dijelaskan pada bagian stop-loss di atas. |
| [Bailey, Borwein, Lopez de Prado & Zhu (2017), "The Probability of Backtest Overfitting", Journal of Computational Finance 20(4), 39-69](https://www.davidhbailey.com/dhbpapers/backtest-prob.pdf) | Constraint/Method | Banyak percobaan konfigurasi dapat menghasilkan pemenang historis semu. Paper mengembangkan penilaian PBO/CSCV; holdout biasa tidak selalu memadai. Tahun 2015 pada entri sebelumnya adalah versi manuskrip; publikasi final 2017 dikonfirmasi pada [direktori penulis](https://www.davidhbailey.com/dhbpapers/). |

**Implikasi untuk Daun Merah:**

1. Evaluasi timestamp dan surprise event yang benar-benar relevan; label konflik waktu saja tidak membuktikan sebab SL. Penemuan harga setelah berita tidak sama dengan likuiditas pulih. Literatur ini tidak menetapkan cooldown enam jam atau durasi tunggu lain untuk bot.
2. Sentuhan support/resistance bisa diikuti pembalikan maupun kelanjutan. Pengelompokan stop bukan bukti broker memburu SL suatu akun. Konfirmasi entry dan SL di belakang struktur merupakan kandidat uji, bukan jaminan profit; studi FX bank tidak otomatis berlaku identik pada gold spot.
3. SL lebih lebar harus dibandingkan dengan ukuran posisi lebih kecil pada risiko uang tetap. Hasil paper portofolio tidak boleh dipakai untuk menetapkan ATR multiplier optimal tanpa pengujian instrumen dan horizon yang sesuai.
4. Bandingkan keuntungan bersih, biaya, kerugian maksimum, dan hilangnya winner, bukan win rate saja. Tetapkan sedikit kandidat sebelum uji; validasi terpisah secara waktu dan hindari kebocoran trade yang tumpang tindih. Tidak ada klaim telah menjalankan CSCV hanya karena mengutip paper.
5. Rujukan ini mendukung mekanisme yang serupa, **bukan penelitian persis atas konfigurasi LLM/pair/rule proyek atau bukti bahwa sistem akan profit**. Seluruh angka histori dan eksperimen internal berada di `professional_llm_trader/riset.md` S367, tidak disalin ke daftar pustaka.

## Ekspektasi pertumbuhan AS dalam Survey of Professional Forecasters

| Sumber | Tipe | Temuan inti dan implikasi |
|---|---|---|
| Federal Reserve Bank of Philadelphia, *Survey of Professional Forecasters*, [median forecasts](https://www.philadelphiafed.org/surveys-and-data/real-time-data-research/median-forecasts), [jadwal publikasi historis](https://www.philadelphiafed.org/-/media/frbp/assets/surveys-and-data/survey-of-professional-forecasters/spf-release-dates.txt) | Method | Bank menerbitkan ramalan per kuartal dan tanggal rilis publik tiap survei. Gunakan tanggal publikasi untuk menentukan kapan sinyal tersedia, lalu bandingkan target kuartal yang sama pada dua survei berturutan. |

**Implikasi untuk Daun Merah.** Perubahan konsensus pertumbuhan AS dapat diukur tanpa memakai realisasi PDB yang sudah direvisi. Hasil trading atas sumber ini berada di riset Professional LLM Trader.

## Penetapan kurs USD/JPY di Tokyo

| Sumber | Tipe | Temuan dan implikasi |
|---|---|---|
| Takatoshi Ito & Masahiro Yamada (2017), *Journal of International Economics*, [Puzzles in the Tokyo fixing in the forex market: Order imbalances and Bank pricing](https://www.sciencedirect.com/science/article/abs/pii/S0022199617301204) | Method | Pesanan nasabah sebelum penetapan kurs cenderung membeli dolar. Studi membedakan kurs bank yang diumumkan kepada nasabah dari transaksi antarbank. Riset auto-entry harus memeriksa harga yang dapat diperdagangkan, waktu masuk sesudah publikasi, spread dan komisi. |

**Implikasi untuk Daun Merah.** Kalender hari kerja dan data per menit atau tick diperlukan untuk menguji jendela 09.55 waktu Tokyo. Hasil pengujian lokal berada di riset Professional LLM Trader.

---

## 16. Emas (XAU/USD): periodisitas intraday, momentum tren, batas bukti aturan teknikal (relevan: Goldie v3.1 XAU/USD, riset 2026-12-24)

Semua sitasi diverifikasi 24 Desember 2026 ke halaman penerbit/DOI (judul, penulis, tahun, jurnal). Dipakai untuk membingkai riset Goldie; angka eksperimen internal ada di `daun_merah_riset.md`, bukan disalin ke sini.

| Paper | Tipe | Temuan inti |
|---|---|---|
| [Batten, Lucey, McGroarty, Peat & Urquhart (2017), "Stylized facts of intraday precious metals", PLOS ONE 12(4), e0174232](https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0174232) | Constraint/Method | Data 5 menit emas dan logam mulia 2000–2015: return, volume, dan spread punya periodisitas intraday kuat yang terikat buka/tutup pasar utama; volume tertinggi saat tumpang-tindih Eropa–Amerika Utara dan spread terendah saat pasar Eropa aktif. Tidak membuktikan pola arah per jam yang konsisten. |
| [Iwatsubo, Watkins & Xu (2018), "Intraday seasonality in efficiency, liquidity, volatility and volume: Platinum and gold futures in Tokyo and New York", Journal of Commodity Markets 11, 59–71](https://doi.org/10.1016/j.jcomm.2018.05.001) | Constraint | Data 1 menit futures emas/platinum Tokyo–New York: jam Tokyo lebih didominasi uninformed trading, jam New York menunjukkan bukti informed trading. Studi mikrostrutur, bukan uji profitabilitas arah sesi. |
| [Blose, Gondhalekar & Kort (2018), "Overnight versus day returns in gold and gold related assets", Journal of Economics and Finance 42, 526–549](https://doi.org/10.1007/s12197-017-9403-0) | Constraint/Method | Return overnight signifikan positif dan return siang signifikan negatif pada futures emas COMEX, spot London Fix, dan aset terkait emas; bertahan di pasar naik/turun dan setelah biaya transaksi. Menunjukkan hasil sangat bergantung jendela kepemilikan (siang vs semalam). |
| [Batten, Lucey, McGroarty, Peat & Urquhart (2018), "Does intraday technical trading have predictive power in precious metal markets?", Journal of International Financial Markets, Institutions and Money 52, 102–113](https://doi.org/10.1016/j.intfin.2017.06.005) | Constraint/Application | Aturan moving average pada data 5 menit emas/perak 2008–2015: parameter standar pendek tidak punya daya prediksi; setelah menjelajah banyak parameter, sebagian kombinasi parameter **panjang** signifikan di emas (tidak di perak), dengan uji bootstrap data-snooping. |
| [Moskowitz, Ooi & Pedersen (2012), "Time series momentum", Journal of Financial Economics 104(2), 228–250](https://doi.org/10.1016/j.jfineco.2011.11.003) | Method | Time-series momentum 1–12 bulan muncul di 58 futures likuid termasuk emas; edge horizon bulanan, bukan bukti untuk entry pullback H1. |
| [Szakmary, Shen & Sharma (2010), "Trend-following trading strategies in commodity futures: A re-examination", Journal of Banking & Finance 34(2), 409–426](https://doi.org/10.1016/j.jbankfin.2009.08.004) | Method | Data bulanan 48 tahun, 28 futures komoditas: moving average crossover dan channel memberi return bersih positif di ≥22/28 pasar untuk semua parameterisasi; menguat di sebagian besar subperiode, tetapi profitabilitas melemah di periode terbaru. |
| [Park & Irwin (2010), "A reality check on technical trading rule profits in the U.S. futures markets", Journal of Futures Markets 30(7), 633–659](https://doi.org/10.1002/fut.20435) | Constraint | 17 pasar futures AS 1985–2004: setelah koreksi data-snooping (White Bootstrap Reality Check, Hansen SPA), aturan terbaik hanya signifikan di 2/17 pasar. |
| [Yen & Hsu (2010), "Profitability of technical analysis in financial and commodity futures markets — A reality check", Decision Support Systems 50(1), 128–139](https://doi.org/10.1016/j.dss.2010.07.008) | Constraint | 8.061 aturan teknikal di 10 pasar futures (termasuk emas COMEX): aturan terbaik in-sample umumnya tidak bertahan out-of-sample setelah koreksi SPA. |

**Implikasi untuk Daun Merah.** (1) Periodisitas intraday dan perbedaan sesi/tutup-buka mendukung pengujian jam entry dan lama tahan (temuan internal: klaster 08–13 UTC dan tahan 16 jam), tetapi literatur tidak memvalidasi angka Goldie. (2) Latar trend-following commodity/horizon panjang masuk akal; klaim edge H1 harus diukur sendiri dan diwaspadai sebagai rentan data-snooping. (3) Aturan teknikal intraday emas dengan parameter pendek tidak terbukti; parameter panjang lebih didukung — konsisten dengan filter EMA50/200 yang sudah ada, bukan dengan menumpuk filter baru. (4) Tidak ada paper di sini yang membuktikan RSI(2) H1 emas menguntungkan; temuan internal bahwa mesin RSI2 Turn tidak ber-edge sejalan dengan sikap skeptis literatur reality check.
