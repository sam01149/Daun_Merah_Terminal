# Kalender Ekonomi Daun Merah — Riset Driver vs Quiet Anchor & Jadwal Minggu Tenang

```
=== ATURAN FILE INI (WAJIB PATUH — SOT: ATURAN.md di root) ===
TUJUAN   : Mencatat hasil backtest Driver vs Quiet Anchor serta daftar tanggal kalender ekonomi mingguan ke depan yang bebas High-Impact (maksimal Medium Impact) untuk 8 mata uang utama.
BOLEH    : Data jadwal kalender ke depan bertanggal & sumber jelas, hasil backtest terukur beserta batas statistiknya, aturan seleksi Anchor vs Driver.
DILARANG : Changelog teknis kode (-> daun_merah.md), konfigurasi produksi AI/vendor (-> daun_merah_ai.md / daun_merah_vendor.md), klaim edge pasti jika p-value belum signifikan.
FORMAT   : Perbarui jadwal mingguan ke depan per blok tanggal (semua jam dalam WIB / UTC+7); ringkasan temuan riset ditautkan ke daun_merah_riset.md.
Entri yang melanggar = salah tempat, wajib dipindah.
```

> **Tujuan riset kalender:** Petakan minggu tenang untuk delapan mata uang, lalu uji apakah kalender membantu memilih waktu untuk setup yang sudah punya arah makro dan konfirmasi teknikal. Simulasi Driver vs Quiet Anchor berbasis kejutan USD tercatat sebagai tahap awal di §1. [Uji kalender pada setup makro dan teknikal](#uji-kalender-pada-setup-makro-dan-teknikal)

> **Reproduksi:** perintah backtest di laporan ini dijalankan dari workspace riset
> lokal, yang menyimpan skrip eksperimen dan data historis pada path terkait.

## Status riset kalender

**Belum selesai, per 1 Desember 2026.** Pertanyaan utama masih terbuka. Pada minggu ketika salah satu dari delapan mata uang bebas High Impact, kapan harga pasangan lebih konsisten mengikuti bias fundamental relatif kedua mata uang, dan kapan kalender tersebut membantu memilih jendela eksekusi setelah setup teknikal terbentuk?

**Bukti yang sudah ada.** Riwayat kalender per mata uang dan data harga telah diperiksa. Pada uji arah mingguan, harga searah skor makro pada 54,3% pengamatan ketika tepat satu sisi tenang dan 51,8% ketika kedua sisi punya High Impact. Kelebihan itu tidak bertahan konsisten pada perbandingan setelah komposisi pair dan periode disesuaikan. Varian penggerak makro baru dengan lawan netral ketat memberi +4,57R dari 35 posisi pada gabungan 2014–2021. Angka tersebut berlaku untuk definisi penggerak, lawan, aturan H4, dan biaya yang dibakukan dalam varian itu. [Uji arah dan eksekusi](#uji-kalender-pada-setup-makro-dan-teknikal) · [Validasi varian netral ketat](#validasi-netral-ketat-pada-20182021)

**Yang belum terjawab.** Belum ada dasar yang cukup untuk memilih minggu atau jendela entry berdasarkan kalender bagi cara trading pengguna. Analisis berikutnya perlu berangkat dari peta minggu tenang per mata uang dan bias makro kedua sisi yang tersedia saat itu. Nilai arah, besarnya gerak, dan gerak balik sebelum memakai aturan entry tertentu. Setelah itu, bandingkan manfaat kalender pada setup teknikal yang setara dan pertimbangkan jadwal sisi lawan selama posisi terbuka.

---

## 1. Hasil Backtest: Driver USD vs Quiet Anchor (Jan 2024 – Mar 2025)

Hasil uji awal ini disimpan sebagai riwayat. Untuk penilaian strategi setelah pembatasan satu posisi per rilis, gunakan [uji H1 2020–2026](#uji-lanjutan-h1-20202026).

**Sumber data & metodologi:**
- **Kalender:** 6.195 baris historis Forex Factory (`2024-01-01` s/d `2025-04-07`) dengan label asli *High / Medium / Low Impact*, nilai `Actual` dan `Forecast`.
- **Harga:** OHLC harian Yahoo Finance (`1d`) untuk 7 pair utama USD (`EURUSD`, `GBPUSD`, `AUDUSD`, `NZDUSD`, `USDCAD`, `USDCHF`, `USDJPY`).
- **Pemicu Driver:** kejutan jelas data *High-Impact* USD (`Core CPI m/m` / `CPI m/m` beda >= 0,05%, `Non-Farm Employment Change` beda >= 25K, `ISM Manufacturing/Services PMI` beda >= 1,0 poin, `Retail Sales m/m` beda >= 0,2%). Hari dengan dua sinyal berlawanan arah dikeluarkan (46 hari kejutan bersih dari 47 hari).
- **Aturan eksekusi seragam (tanpa *cherry-picking* chart & tanpa *look-ahead*):**
  - Entry pada **Close hari rilis (`D0 Close`)** searah kejutan USD.
  - **SL = `1,0x ATR(14)`**, **TP = `1,5x ATR(14)`**, keluar paksa maksimal hari ke-5 (`D+5 Close`) jika belum kena SL/TP.
  - Biaya transaksi **1,5 pip** dipotong di setiap trade.
- **Definisi kelompok pembanding:**
  - **Keranjang A — Anchor Tenang:** mata uang lawan memiliki **0 event High-Impact** pada jendela `D0` s/d `D0+5` hari kalender.
  - **Keranjang B — Lawan Sibuk:** mata uang lawan memiliki **>= 1 event High-Impact** pada jendela `D0` s/d `D0+5` hari kalender.

### Tabel Hasil Perbandingan

| Skenario Uji | Keranjang A: Anchor Tenang | Keranjang B: Lawan Sibuk | Catatan |
|---|---|---|---|
| **Semua kejutan USD** (CPI, NFP, ISM, Retail) | N=159 \| Win **50,9%** \| Total **+21,04R** (+0,132R/trade) \| MaxDD 20,53R | N=128 \| Win 46,9% \| Total +1,79R (+0,014R/trade) \| MaxDD 22,96R | Anchor Tenang unggul +19,25R |
| **Khusus CPI & NFP saja** (Driver Tier-1) | N=71 \| Win **62,0%** \| Total **+31,42R** (+0,442R/trade) \| MaxDD **6,02R** | N=41 \| Win 61,0% \| Total +11,35R (+0,277R/trade) \| MaxDD 8,22R | ISM & Retail justru menyumbang rugi di kedua kelompok |
| **Portfolio 1R/hari kejadian** (risiko dibagi rata per hari) | N=41 hari \| Win **56,1%** \| Total **+3,34R** (+0,081R/event) \| MaxDD **5,66R** | N=41 hari \| Win 43,9% \| Total +1,26R (+0,031R/event) \| MaxDD 7,05R | Selisih +0,051R/event, **one-sided p = 0,3281** |

### Breakdown per Mata Uang Anchor Tenang (Semua Kejutan USD)

| Anchor | N | Win Rate | Total R | Avg R/trade | Avg 3D Net (pip) |
|---|---:|---:|---:|---:|---:|
| **JPY** | 40 | 55,0% | +6,09R | +0,152R | +6,5 |
| **AUD** | 17 | 58,8% | +4,95R | +0,291R | +1,4 |
| **CHF** | 29 | 51,7% | +4,51R | +0,156R | -4,7 |
| **GBP** | 15 | 53,3% | +2,06R | +0,137R | +14,0 |
| **EUR** | 30 | 43,3% | +1,15R | +0,038R | +0,5 |
| **CAD** | 12 | 50,0% | +0,77R | +0,064R | +12,6 |
| **NZD** | 30 | 40,0% | -1,85R | -0,062R | -6,4 |

### Batas & Kesimpulan Uji Backtest
1. **Arah hasil mendukung konsep:** dengan aturan entry/exit yang identik, memilih **Anchor Tenang** secara konsisten mengungguli **Lawan Sibuk** (win rate lebih tinggi, total R lebih besar, drawdown lebih rendah), dan efeknya paling kuat saat Driver dibatasi hanya pada **US CPI & US NFP** (Win Rate 62,0%, +31,42R, MaxDD 6,02R).
2. **Belum signifikan secara statistik pada level event-portfolio (`p = 0,3281`, N=41 hari):** karena banyak pair USD bergerak searah pada hari yang sama, uji per hari kejadian menunjukkan keunggulan +0,051R/event belum lolos ambang statistik konvensional. Perlu sampel lebih panjang (2022–2023 & 2025–2026) serta integrasi filter konfirmasi teknikal/risk-regime sebelum dijadikan aturan otomatis.
3. **Catatan safe-haven:** dalam uji dengan filter mengecualikan short JPY/CHF saat kejutan USD bearish (`N=144`), performa rata-rata per trade naik tipis dari `+0,102R` menjadi `+0,108R`.

### Uji lanjutan H1 2020–2026

**1 Desember 2026.** Dalam periode uji terpisah (April 2025–13 November 2026), strategi yang hanya memilih lawan tenang menghasilkan **−1,53R dalam 24 posisi**. Pada 23 tanggal yang bisa dibandingkan langsung, lawan tenang menghasilkan **−0,55R**, sementara lawan sibuk **+5,37R**. Selisih sebesar **−0,257R per rilis** memiliki interval bootstrap 95% **[−0,752R, +0,296R]**. Data belum menunjukkan bahwa filter kalender memberi keunggulan atau bahwa strategi lawan tenang menghasilkan profit secara konsisten. `1R` adalah jarak risiko awal per posisi sebelum biaya.

#### Hasil utama

| Periode | Rilis yang bisa dibandingkan | Tenang, total / rata-rata | Sibuk, total / rata-rata | Tenang sebagai strategi mandiri |
|---|---:|---:|---:|---:|
| 2020–2023, sampel retrospektif tambahan | 54 | +4,99R / +0,092R | +1,34R / +0,025R | +4,40R, 57 posisi |
| Jan 2024–Mar 2025, cakupan uji awal | 16 | −2,81R / −0,175R | −3,91R / −0,244R | −4,85R, 18 posisi |
| **Apr 2025–13 Nov 2026, periode uji terpisah** | **23** | **−0,55R / −0,024R** | **+5,37R / +0,233R** | **−1,53R, 24 posisi** |
| Jan 2020–13 Nov 2026, keseluruhan | 93 | +1,63R / +0,018R | +2,81R / +0,030R | −1,99R, 99 posisi |

Pada periode uji terpisah, 43,5% posisi lawan tenang berakhir untung dan penurunan terbesar dari puncak hasilnya 5,47R. Lawan sibuk mencatat 56,5% dan 3,81R. Stop-loss tersentuh pada 12 dari 23 posisi lawan tenang dan 8 dari 23 posisi lawan sibuk. Untuk strategi tenang mandiri, rata-ratanya −0,064R per posisi dengan interval 95% [−0,495R, +0,417R] dan penurunan terbesar 6,45R. Uji satu sisi untuk keunggulan tenang atas sibuk menghasilkan `p = 0,840` pada periode terpisah dan `p = 0,541` untuk keseluruhan. Interval dihasilkan dari 10.000 pengambilan ulang blok kalender 28 hari pada selisih kedua posisi di rilis yang sama.

| Pemeriksaan periode uji terpisah | Rilis | Tenang | Sibuk | Tenang mandiri |
|---|---:|---:|---:|---:|
| CPI saja | 10 | +3,49R | +3,65R | +2,51R |
| NFP saja | 13 | −4,04R | +1,72R | −4,04R |
| Spread 2×, slippage 0,5 pip dan tambahan biaya pendanaan 2 poin persentase per tahun | 23 | −0,97R | +2,87R | −1,96R |
| Entry pada pembukaan H1 pertama setelah rilis, sekitar 30 menit | 22 | +0,41R | +13,61R | +1,27R |
| Kalender hanya selama minggu rilis, posisi tetap boleh menginap sampai D+5 | 26 | +1,40R | +5,65R | −0,21R |

Rincian CPI dan NFP memakai posisi yang lolos aturan portofolio gabungan, sehingga jumlah rilisnya kecil dan angka tersebut bersifat eksploratif. Uji tambahan pada Januari 2020–Februari 2022 dengan bid dan ask asli Dukascopy menghasilkan −4,85R untuk lawan tenang dan −1,43R untuk lawan sibuk pada masing-masing 32 posisi. HistData dengan spread perkiraan pada rentang yang sama menghasilkan −3,61R dan −3,03R pada masing-masing 31 posisi. Kedua sumber memberi arah hasil yang sama pada rentang itu, dengan perbedaan pemilihan pair dan besar hasil.

#### Data, aturan, dan batas interpretasi

- **Kalender dan sinyal.** Arsip Hanover memuat 31.155 agenda untuk delapan mata uang pada rentang uji. Dari 157 tanggal CPI atau NFP berlabel High yang tercatat, 28 berada di bawah ambang kejutan dan satu rilis (10 November 2026) memiliki jendela lima sesi yang melampaui batas harga. Arah USD mengikuti selisih actual terhadap forecast minimal 0,05 poin persentase untuk CPI m/m atau core CPI m/m berlabel High dan 25 ribu untuk NFP. Bila dua sinyal dalam rilis berbeda arah, tanggal dilewati. Seluruh 33 baris CPI/NFP pada sampel 2026 cocok dengan arsip kedua, termasuk jam UTC, actual, dan forecast. Rilis CPI bulanan yang terdampak penutupan pemerintah AS 2025 mengikuti ketersediaan seri aslinya. [Arsip Hanover](https://www.forexfactory.com/thread/post/8386334) · [CSV UTC yang digunakan](https://drive.google.com/file/d/1Nm74wfM3fs0lV4rko4NqiraBFXHOnH8z/view) · [Arsip pembanding 2026](https://github.com/janickfarrell/forfac) · [Jadwal BLS setelah penutupan pemerintah](https://www.bls.gov/bls/2025-lapse-revised-release-dates.htm)
- **Definisi tenang dan pemilihan posisi.** Status tenang berarti nol High sejak Minggu pukul 17.00 New York sampai akhir minggu rilis dan seluruh jendela posisi yang direncanakan. Dampak Medium masih diperbolehkan. Lawan dengan setidaknya satu High menjadi pembanding. Dalam tiap kelompok, pilih satu pair dengan spread terkecil relatif terhadap ATR berdasarkan 24 batang H1 sebelum entry. Dari 128 rilis dengan horizon lengkap, 116 punya kedua kelompok dan 12 tidak punya lawan tenang yang memenuhi syarat. Sebanyak 23 dari 116 rilis dilewati di pembandingan berpasangan karena posisi sebelumnya masih terbuka di salah satu kelompok. Strategi mandiri hanya memperhitungkan posisi tenangnya sendiri.
- **Harga dan eksekusi.** Bid M1 HistData untuk tujuh pair USD diagregasi ke H1 dari waktu sumber UTC−5 tetap. Desember 2019 dari Dukascopy digunakan untuk pemanasan ATR dan untuk menaksir ask dari median spread per pair dan jam New York sebelum periode uji. Arsip HistData yang tersedia berakhir pada 13 November 2026 untuk ketujuh pair. Entry H1 pukul 10.00 New York (sekitar 90 menit setelah rilis), SL 1× ATR(14) harian yang sudah selesai, TP 1,5× ATR, dan batas keluar D+5 sesi pada penutupan New York. Jika satu H1 menyentuh kedua batas, SL didahulukan. Stop yang dilompati gap memakai harga pembukaan yang lebih buruk. Jika harga penutupan terjadwal kosong, eksekusi menggunakan pembukaan H1 berikutnya di pair yang sama. Kasus ini terjadi sekali pada NZD/USD dalam simulasi utama, dari rilis 12 April 2023. [Spesifikasi HistData](https://www.histdata.com/f-a-q/data-files-detailed-specification/) · [Harga historis bid/ask Dukascopy](https://www.dukascopy.com/api/data/get/historical-data-export)
- **Biaya.** Hasil memakai estimasi spread, komisi pulang-pergi 0,70 pip, slippage 0,25 pip pada entry dan exit pasar/stop, serta biaya atau kredit inap per hari berdasarkan selisih suku bunga kebijakan harian BIS dan tambahan 1 poin persentase per tahun. Model mengenakan tiga hari biaya pada Rabu, atau Kamis untuk USD/CAD. Swap aktual broker serta penyesuaian libur settlement belum tersedia dalam simulasi. [Suku bunga harian BIS](https://data.bis.org/topics/CBPOL) · [Ketentuan rollover Dukascopy](https://wiki.dukascopy.com/en/forex-cfds/account-management/rollovers)
- **Kekuatan bukti.** Tanggal pengujian terpisah dimulai setelah periode uji awal. Tidak ada pencarian parameter optimal pada periode itu. Kalender historis bisa memuat jadwal dan label yang diperbarui setelah kejadian. Pemilihan pair menghasilkan konsentrasi USD/JPY (60 dari 93 posisi tenang pada pembandingan keseluruhan), sehingga hasil mengukur aturan pemilihan tersebut dan masih bisa dipengaruhi oleh karakter tiap mata uang.

#### Reproduksi

Simpan CSV UTC Hanover dan [CSV harian BIS](https://stats.bis.org/api/v1/data/WS_CBPOL/D.US+XM+GB+JP+CH+CA+AU+NZ?startPeriod=2019-12-01&endPeriod=2026-11-27&format=csv) ke direktori cache. SHA-256 CSV kalender yang dipakai adalah `b3c8436a2417c69ef3474517b93456a7a0209aa8afbc229207ed50db45f059fa`. Script menghasilkan `report.json` dan `release-audit.csv` dengan setiap rilis, pair terpilih, sebab keluar, biaya, dan hasil.

```powershell
python scripts/download_quiet_anchor_histdata.py .cache/quiet-anchor/histdata
python scripts/download_quiet_anchor_prices.py .cache/quiet-anchor/prices --through-month 2019-12-01
python -X utf8 scripts/backtest_quiet_anchor.py .cache/quiet-anchor/ff-hanover.csv .cache/quiet-anchor/histdata .cache/quiet-anchor/prices .cache/quiet-anchor/bis-rates.csv --out .cache/quiet-anchor/final
```

Untuk memeriksa silang sumber harga, unduh Dukascopy hingga Februari 2022 lalu tambahkan `--verify-dukascopy-through 2022-02-28`. Python memerlukan zona waktu IANA `America/New_York`. Arsip harga dan kalender mentah tinggal di cache lokal.

---

## Uji kalender pada setup makro dan teknikal

### Hasil 28 pasangan

**1 Desember 2026.** Uji membentuk daftar untuk delapan mata uang dari **6 Januari 2020 sampai 6 November 2026**. Ada 357 minggu, sekitar 1,17 juta candle H1, dan 9.285 observasi pair-minggu dengan harga pembuka serta penutup yang tersedia. Periode uji terpisah dimulai April 2025. Ketersediaan skor growth dan inflasi bergantung pada riwayat rilis dan kecukupan keluarga indikator. Jumlah minggu dengan skor gabungan berkisar dari 93 untuk NZD hingga 208 untuk EUR dan USD.

**Minggu tenang menurut arsip Forex Factory.** Di seluruh 357 minggu, JPY tenang 285 minggu, CHF 283, NZD 206, EUR 196, AUD 107, GBP 105, CAD 93, dan USD 15. Status mengizinkan rilis Medium. Ledger menyimpan tanggal dan batas WIB, jumlah rilis, penilaian makro, serta gerak masing-masing mata uang terhadap rata-rata tujuh sisi lawan bila harga tersedia lengkap.

#### Apakah harga mengikuti makro?

| Kalender kedua sisi | Pair-minggu dengan arah makro | Harga searah makro | Rata-rata gerak sesuai arah |
|---|---:|---:|---:|
| Kedua sisi ada High Impact | 197 | 51,8% | +0,071% |
| Tepat satu sisi tenang | 317 | 54,3% | +0,095% |
| Kedua sisi tenang | 144 | 52,8% | −0,004% |

Angka tersebut berasal dari periode uji terpisah dengan skor growth dan inflasi. Setelah mencocokkan pair, tahun, dan arah makro, rata-rata gerak relatif untuk minimal satu sisi tenang lebih kecil **0,063 poin persentase** dibanding minggu dengan High di kedua sisi. Selisih berubah dari +0,103 poin pada bagian 2025 menjadi −0,227 poin pada 2026. Pada keranjang per mata uang, misalnya NZD tenang searah skor makro dalam 17 dari 33 minggu yang memenuhi syarat, sedangkan NZD dengan High searah dalam 13 dari 21. Sampel USD yang tenang hanya dua minggu dengan skor tegas dan keranjang harga lengkap pada periode uji.

#### Apakah eksekusinya lebih baik?

| Aturan eksekusi pada model utama | Posisi | Hasil bersih | Gerak melawan posisi, 4 jam pertama | Kena stop |
|---|---:|---:|---:|---:|
| Setup makro dan H4 | 81 | +1,99R | 0,244R | 13,6% |
| Minimal satu sisi tenang seminggu | 76 | −3,48R | 0,254R | 18,4% |
| Lewati jendela satu jam sebelum dan sesudah High pada kedua sisi | 81 | +2,78R | 0,235R | 13,6% |
| Minggu tenang dan jendela rilis | 76 | −1,86R | 0,245R | 18,4% |
| Jendela rilis kedua sisi dengan tambahan USD untuk cross | 81 | +2,73R | 0,230R | 12,3% |

Selisih aturan minggu tenang dari baseline adalah **−0,068R** per minggu yang punya kesempatan, dengan interval bootstrap 95% [−0,176R, +0,037R]. Filter jam rilis memberi **+0,010R** per kesempatan mingguan dengan interval [−0,004R, +0,030R]. Pemilihan posisi berubah pada 24 minggu dengan filter mingguan dan hanya empat minggu dengan filter jam rilis. Hasil untuk pair USD dan cross juga bervariasi. Filter mingguan mengubah −7,56R menjadi −5,60R pada tujuh pair USD, dan +4,29R menjadi +3,72R pada 21 cross.

Di seluruh kesempatan H4 periode uji, sebelum memilih maksimal satu posisi mingguan, ada **205** kandidat dekat rilis dan **1.423** di luar jendela. Setelah mencocokkan pair, tahun, hari, dan arah, gerak melawan posisi dalam empat jam lebih besar sekitar **0,035R** di dekat rilis. Ukuran yang lebih langsung untuk dugaan noise, yaitu stop tersentuh lalu harga kembali ke arah setup hingga teoritis untung saat penutupan terjadwal, tidak berubah dalam pembandingan itu. Hubungan waktu rilis dengan gerak balik teramati. Manfaat hasil bersih dari melewatinya masih belum pasti.

#### Kapan hasilnya berubah?

Dengan **perubahan suku bunga kebijakan 90 hari** sebagai pengukur makro, filter mingguan mengubah hasil dari **−2,60R menjadi +2,83R** pada periode uji terpisah. Selisih per kesempatan **+0,065R** dengan interval [+0,019R, +0,119R]. Perbaikan relatif juga terlihat pada data sebelum periode uji, dengan baseline −10,47R dan filter mingguan −0,07R. Dalam periode uji, hasil pair USD berubah dari −7,35R ke −4,22R, dan cross dari −0,60R ke +2,10R. Tingkat kena stop di model suku bunga hampir sama, 9,6% pada baseline dan 9,8% dengan filter. Perbaikan hasil ini belum menunjukkan bahwa efeknya berasal dari berkurangnya stop karena noise.

| Cek tambahan pada model suku bunga | Tanpa filter kalender | Minggu tenang | Selisih rata-rata per kesempatan, interval 95% |
|---|---:|---:|---:|
| Jam London | −0,92R | +1,27R | +0,026R [−0,020R, +0,073R] |
| Batas keluar D+3 sesi | +0,02R | +8,25R | +0,099R [+0,035R, +0,174R] |
| Biaya lebih tinggi | −7,18R | −0,92R | +0,075R [+0,023R, +0,137R] |

Tiga cek tambahan tersebut memakai periode uji yang sama setelah perbedaan pada model suku bunga ditemukan. Temuan masih eksploratif dan intervalnya belum dikoreksi untuk pengujian berulang. Biaya tinggi menghapus keuntungan bersih meski selisih dengan baseline tetap positif.

Dengan model growth saja atau teknikal breakout, filter mingguan juga memperbaiki hasil periode uji secara nominal. Interval selisih keduanya masih mencakup nol. Pada model utama, hasil filter mingguan lebih rendah untuk slot London, penahanan tiga sesi, dan simulasi biaya tinggi. Rata-rata dari beberapa rancangan tidak dipakai untuk mengesahkan satu filter. **Minggu tenang layak dipakai sebagai daftar awal riset. Keunggulan eksekusinya bergantung pada definisi arah makro dan belum terbukti berlaku umum.**

### Metode dan cakupan

**Pertanyaan.** Apakah selisih makro kedua mata uang lebih sering terlihat di harga ketika salah satu mata uang tenang, dan apakah filter kalender memperbaiki cara mengeksekusi setup yang sudah searah makro? Analisis arah mingguan dan simulasi transaksi menjawab dua pertanyaan tersebut.

- **Kalender dan harga.** Daftar minggu dan status High, Medium, Low dibuat untuk USD, EUR, GBP, JPY, CHF, CAD, AUD, dan NZD. Minggu pasar berlangsung dari Minggu 17.00 sampai Jumat 17.00 New York. Ledger menyertakan batas waktu WIB, pergerakan terhadap keranjang tujuh lawan bila harga lengkap, dan skor makro tiap mata uang. Bid M1 HistData dari 28 pair langsung diagregasi ke H1. [Arsip kalender Hanover](https://www.forexfactory.com/thread/post/8386334) · [Spesifikasi data HistData](https://www.histdata.com/f-a-q/data-files-detailed-specification/)
- **Sinyal makro.** Saat minggu dibuka, bekukan rata-rata skor growth dan inflasi Daun Merah yang dihitung dari arsip aktual versus konsensus TradingView. Riwayat pembanding tiap seri hanya memakai rilis sebelumnya. Selisih pair minimal 0,30 dan kedua mata uang tidak boleh sama-sama kuat atau sama-sama lemah menurut batas netral ±0,15. Uji ulang dengan skor growth saja dan dengan selisih perubahan suku bunga kebijakan 90 hari (minimal 25 bps). Suku bunga kebijakan adalah keputusan yang sudah berlaku. [Kalender TradingView](https://www.tradingview.com/economic-calendar/) · [Suku bunga harian BIS](https://data.bis.org/topics/CBPOL)
- **Arah harga.** Bandingkan open Senin pukul 08.00 New York dengan close Jumat. Arah dihitung setelah menyesuaikan posisi mata uang di base atau quote. Rata-rata relatif terhadap tujuh mata uang lain dihitung dari pair yang punya harga pembuka dan penutup lengkap. Perbandingan arah pair juga dihitung di dalam pair, tahun, dan arah makro yang sama untuk mengurangi pengaruh komposisi sampel.
- **Eksekusi.** Entry harian pukul 08.00 New York bila penutupan batang H4 terakhir searah makro relatif terhadap rata-rata enam penutupan H4 sebelumnya. Stop 1× ATR(14) harian dan target 1,5× ATR. Tutup paling lambat pada penutupan sesi berikutnya atau Jumat. Tiap strategi mengambil maksimal satu posisi per minggu. Jika beberapa pair lolos pada waktu sama, pilih selisih makro terbesar. Varian tambahan memakai slot London 03.00 New York, breakout enam batang H4, batas keluar D+3 sesi (tetap dibatasi Jumat), dan biaya lebih tinggi.
- **Filter.** Baseline menjalankan syarat makro dan teknikal yang sama. Filter mingguan meminta minimal satu sisi nol High Impact. Filter jam rilis melewati entry yang berjarak hingga 60 menit sebelum atau sesudah High Impact pada salah satu sisi pair. Uji gabungan menjalankan keduanya. Varian kalender global juga menghitung jendela USD pada cross non-USD. Minggu ketika filter melewatkan semua kesempatan diberi hasil nol pada perbandingan per kesempatan mingguan.
- **Ukuran dan biaya.** Ukur hasil bersih, gerak melawan entry selama empat jam pertama, dan proporsi posisi yang stop lalu kembali ke arah awal dengan hasil teoritis positif pada batas waktu penahanan. `1R` adalah jarak stop awal. Spread diperkirakan 1 pip untuk pair USD dan 2 pip untuk cross, komisi pulang-pergi 0,70 pip, slippage 0,25 pip pada entry dan exit pasar atau stop, serta estimasi swap dari selisih suku bunga BIS dengan tambahan 1 poin persentase per tahun. Varian biaya lebih tinggi menggandakan spread, slippage, dan tambahan pendanaan.
- **Batas.** Arsip TradingView dan Forex Factory adalah snapshot historis; klasifikasi kalender, jadwal yang dipindah, dan angka awal yang dilihat trader saat itu tidak semuanya dapat diverifikasi. Ukuran makro dan H4 adalah pendekatan yang dibakukan untuk riset. Spread riil pada detik rilis, swap riil broker, dan unsur penilaian makro manual belum tercakup. Tingkat gerak balik menggunakan H1 sehingga lonjakan dalam satu jam bisa terlihat, sedangkan urutan tick di dalamnya belum diketahui. Bootstrap menggunakan blok kalender 28 hari untuk selisih hasil strategi per minggu. [Metode dan batas literatur mikrostruktur FX](https://www.aeaweb.org/articles?id=10.1257%2F000282803321455151)

### Reproduksi

Gunakan kalender Hanover, arsip harga HistData untuk 28 pair, dan CSV BIS dari uji sebelumnya. Tambahkan snapshot TradingView ternormalisasi yang dibuat oleh `scripts/rebuild_macro_foundation.js`. SHA-256 snapshot yang dipakai adalah `d90e4d8744c0e14a1fd48ed31c31baa365bf750e675191038e99a7bfd2ec8e1b`. Perekaman hasil mencakup `weeks_by_currency.csv`, `pair_week_returns.csv`, `trade_opportunities.csv`, dan `report.json`.

```powershell
python scripts/download_quiet_anchor_histdata.py .cache/quiet-anchor/histdata --pairs EURUSD GBPUSD AUDUSD NZDUSD USDCAD USDCHF USDJPY EURGBP EURAUD EURNZD EURCAD EURCHF EURJPY GBPAUD GBPNZD GBPCAD GBPCHF GBPJPY AUDNZD AUDCAD AUDCHF AUDJPY NZDCAD NZDCHF NZDJPY CADCHF CADJPY CHFJPY
python -X utf8 scripts/backtest_quiet_calendar.py .cache/quiet-anchor .cache/macro-foundation-v2/normalized.json .cache/quiet-anchor/macro-final
```

---

## Uji penggerak menjelang transisi ke minggu tenang

**1 Desember 2026.** Uji ini mencari penggerak baru menjelang penutupan minggu sebelumnya, lalu mengukur kelanjutan geraknya pada minggu berikutnya. Cakupan mencakup 28 pair dari delapan mata uang, dengan riwayat kalender dan harga 2022–6 November 2026. Periode uji terpisah dimulai April 2025. Yang dikategorikan tenang adalah **mata uang penggerak itu sendiri**, yaitu nol High Impact pada minggu berikutnya.

### Hasil periode uji terpisah

| Makro lawan | Jadwal penggerak sesudah munculnya driver | Harga pekan berikut searah | Rata-rata gerak bertanda | Posisi H4 | Hasil bersih |
|---|---|---:|---:|---:|---:|
| Netral | Tenang | 56/102 (54,9%) | +0,051% | 28 | −2,37R |
| Netral | Ada High Impact | 81/175 (46,3%) | −0,119% | 37 | +1,21R |
| Netral | Semua jadwal sebagai baseline | 137/277 (49,5%) | −0,057% | 58 | −0,82R |
| Netral | Kedua sisi tenang | 31/54 (57,4%) | +0,033% | 23 | +0,74R |
| Jelas berlawanan | Tenang | 7/12 (58,3%) | −0,058% | 6 | −0,45R |
| Jelas berlawanan | Ada High Impact | 21/36 (58,3%) | +0,007% | 20 | +2,45R |

Untuk lawan netral, hasil arah awal lebih sering sesuai saat penggerak masuk minggu tenang. Setelah mencocokkan pair, mata uang penggerak, arah penggerak, dan tahun, selisih rata-rata gerak bertanda adalah **−0,092 poin persentase** pada 34 kelompok pembanding dengan bobot 38 observasi. Sebelum periode uji terpisah, penggerak tenang searah pada **45,0%** observasi dan penggerak dengan High searah pada **53,2%**. Filter tenang pada model utama mengubah hasil setelah biaya sebesar **−0,027R per minggu dengan kesempatan H4**, dengan interval bootstrap 95% [−0,165R, +0,111R].

Ada pola eksploratif ketika **keranjang mata uang penggerak sudah bergerak searah minimal 0,25% pada minggu sebelumnya**. Terhadap lawan netral, penggerak yang lalu masuk minggu tenang searah pada **18 dari 27 observasi (66,7%)**, berasal dari **8 kejadian penggerak-minggu**, dengan hasil H4 **+2,31R dari 8 posisi**. Baseline spesifikasi konfirmasi yang sama mencatat **−1,35R dari 27 posisi**. Selisihnya masih tidak pasti, yaitu +0,135R per minggu [−0,121R, +0,401R]. Pada periode lebih awal, versi minggu tenang dengan konfirmasi harga mencatat 50,0% arah benar dan −0,66R dari 15 posisi. Konfirmasi keranjang memakai perubahan selama minggu sebelumnya sehingga bisa ikut menangkap gerak yang terjadi sebelum rilis penggerak.

Pada cek tambahan **netral ketat**, growth dan inflasi lawan masing-masing harus berada dalam ±0,15, dengan syarat lawan tetap bebas dari penggerak baru yang jelas. Ketika penggerak masuk minggu tenang, 24 dari 43 observasi (55,8%) bergerak searah. Hasilnya **+2,99R dari 22 posisi dan satu stop-loss**, dibanding **+1,80R dari 47 posisi dan sembilan stop-loss** pada baseline semua jadwal dengan definisi netral yang sama. Selisih per kesempatan mingguan +0,025R dengan interval 95% [−0,143R, +0,204R]. Di periode lebih awal, filter yang sama memberi +1,81R dari 21 posisi, sementara baseline semua jadwal memberi −2,58R dari 40 posisi. Versi konfirmasi keranjang pada biaya lebih tinggi memberi +1,99R di delapan posisi periode uji. Pemeriksaan ini masih eksploratif dan memakai arsip historis yang sama.

**Konfirmasi setelah rilis terakhir.** Ketika gerak keranjang minimal 0,25% harus terjadi sesudah rilis terakhir, versi lawan netral dan penggerak tenang searah pada **12 dari 23 observasi (52,2%)** dan menghasilkan **−0,53R dari 8 posisi**. Baseline dengan konfirmasi pascarilis yang sama mencatat **+2,21R dari 19 posisi**. Selisih filter per minggu yang punya kesempatan adalah −0,144R [−0,441R, +0,081R]. Dengan netral ketat sekaligus konfirmasi pascarilis, versi tenang menghasilkan **+0,75R dari 6 posisi**, dan baseline **+2,75R dari 14 posisi**. Hasil dari konfirmasi seluruh minggu sebelumnya tidak bertahan pada definisi pascarilis ini. Keunggulan kalender tenang sebagai aturan entry masih belum terbukti.

### Definisi dan cara mengulang

- **Penggerak jelas.** Ambil tiga sesi terakhir minggu sebelumnya. Rilis ekonomi terstandar dari modul makro Daun Merah harus punya satu kejutan minimal 1,50 simpangan baku kesalahan historis, atau kejutan searah minimal 0,75 dari dua keluarga data. Keputusan suku bunga High Impact yang berbeda minimal 12,5 bps dari konsensus titik juga lolos. Abaikan definisi konsensus berbentuk rentang atau ketaksamaan. Bila ada kejutan material dari arah sebaliknya, mata uang tidak diberi penggerak jelas. Arah dibekukan sebelum minggu target dibuka. [Arsip TradingView](https://www.tradingview.com/economic-calendar/) · [Arsip Forex Factory](https://www.forexfactory.com/thread/post/8386334)
- **Lawan dan hasil arah.** Lawan netral punya skor gabungan growth dan inflasi antara −0,15 sampai +0,15 serta tanpa penggerak baru yang jelas pada jendela sebelumnya. Lawan jelas berlawanan punya penggerak baru yang berlawanan atau skor makro minimal 0,30 ke arah berlawanan. Bila dua sisi sama-sama memenuhi syarat sebagai penggerak satu pair, ambil yang paling kuat berdasarkan kejutan, jumlah keluarga data, waktu rilis, dan nama mata uang. Detail ini ditentukan tanpa mengacu pada kalender minggu target atau hasil harga. Bandingkan harga pembukaan Senin pukul 08.00 New York dengan penutupan Jumat. Setiap pair-minggu dihitung sekali per varian. Gerak harga bertanda positif berarti sesuai arah penggerak.
- **Eksekusi.** Coba entry Senin dan Selasa pukul 08.00 New York, dengan konfirmasi H4 yang sama seperti uji sebelumnya. Lewati satu jam di sekitar High Impact kedua sisi. Batas keluar sesi berikutnya, SL 1× ATR(14) harian dan TP 1,5× ATR. Jika beberapa setup lolos, ambil maksimal satu posisi per minggu per aturan, dengan prioritas waktu dan kekuatan penggerak. Skema spread, slippage, komisi, dan rollover sama dengan uji kalender sebelumnya.
- **Batas dan cek tambahan.** Ulangi dengan seluruh minggu sebelumnya dan biaya lebih tinggi. Netral ketat, biaya lebih tinggi pada versi konfirmasi harga, dan konfirmasi pascarilis dicek setelah melihat hasil awal. Konfirmasi pascarilis memakai harga pembukaan H1 pertama pada atau setelah rilis penggerak terakhir sampai penutupan Jumat. Keranjang dihitung dari tujuh pair dengan dua titik harga lengkap. Bila rilis jatuh di tengah batang, pergerakan sampai jam berikutnya tidak masuk hitungan. Kalender adalah arsip jadwal historis dan skor aktual versus konsensus berasal dari snapshot vendor. Simulasi belum mencakup perubahan panduan bank sentral yang hanya disampaikan secara lisan. Stop dan swap memakai asumsi penelitian. Beberapa pair dapat berbagi mata uang penggerak dan minggu, sehingga 102 observasi pair pada skenario utama hanya mewakili 32 kejadian penggerak-minggu. Statistik per minggu memakai blok 28 hari. [Literatur reaksi FX terhadap rilis makro](https://www.aeaweb.org/articles?id=10.1257%2F000282803321455151)

```powershell
python -X utf8 scripts/backtest_quiet_transition.py .cache/quiet-anchor .cache/macro-foundation-v2/normalized.json .cache/quiet-anchor/macro-final .cache/quiet-anchor/transition-final
```

Output lokal `transition_audit.csv` mencatat tanggal, nama rilis, penggerak, lawan, dan hasil tiap pair. `report.json` memuat perbandingan, ukuran sampel, dan cek sensitivitas.

### Validasi netral ketat pada 2018–2021

Uji terpisah ini membekukan aturan yang dipilih dari riset 2022–2026. Sampel validasi berisi 208 minggu pada **8 Januari 2018–31 Desember 2021** dan 28 pair. Kejutan penggerak harus sudah jelas pada tiga sesi terakhir minggu sebelumnya. Lawan harus memenuhi batas growth dan inflasi masing-masing ±0,15 serta bebas dari penggerak jelas. Syarat entry H4, penutupan, serta prioritas satu posisi per minggu sama seperti uji transisi. Kalender tenang berarti mata uang penggerak punya nol High Impact selama minggu target. Pembanding mencakup kandidat yang sama di semua status kalender. Setiap minggu ketika filter melewatkan kesempatan baseline tetap dihitung sebagai 0R untuk menilai manfaat tambahan filter.

Periode ini belum dipakai untuk memilih versi netral ketat. Syarat pembacaan yang ditetapkan sebelum penghitungan adalah minimal 30 posisi pada filter, hasil bersih positif pada biaya standar dan biaya tinggi, serta batas bawah interval 95% selisih per kesempatan di atas nol. Cek tambahan membagi 2018–2019 dan 2020–2021 serta mengeluarkan satu mata uang penggerak secara bergiliran.

TradingView menyediakan 50.484 baris mentah sejak Desember 2016 untuk pemanasan dan periode uji. Normalisasi menghasilkan 6.192 rilis. Sebanyak 29 identitas rilis yang bentrok dikeluarkan oleh normalizer yang sama. Harga M1 HistData memakai arsip tahunan, dengan suku bunga kebijakan harian dari BIS. Nilai aktual dan konsensus adalah snapshot historis. Spread dan rollover tetap memakai model biaya. [TradingView Economic Calendar](https://www.tradingview.com/economic-calendar/) · [Spesifikasi HistData](https://www.histdata.com/f-a-q/data-files-detailed-specification/) · [Suku bunga BIS](https://data.bis.org/topics/CBPOL)

```powershell
node scripts/rebuild_macro_foundation.js --as-of=2021-12-31T23:59:59Z --dir=.cache/quiet-anchor/macro-replication --fetch
python -X utf8 scripts/validate_quiet_transition.py .cache/quiet-anchor .cache/quiet-anchor/macro-replication/normalized.json .cache/quiet-anchor/transition-replication
```

Validasi memerlukan arsip tahunan HistData 2018–2021 untuk seluruh 28 pair dan `bis-rates-replication.csv` dengan kolom `FREQ,REF_AREA,TIME_PERIOD,OBS_VALUE`. Seri BIS harian yang dipakai adalah US, XM, GB, JP, CH, CA, AU, NZ, dari September 2017 sampai Desember 2021. Skrip menyimpan kandidat ke `replication_audit.csv` dan ringkasan ke `report.json`.

| Biaya pada 2018–2021 | Penggerak masuk minggu tenang | Baseline semua jadwal | Selisih per kesempatan, interval 95% |
|---|---:|---:|---:|
| Standar | +1,56R dari 18 posisi | −3,34R dari 33 posisi | +0,148R [−0,015R, +0,315R] |
| Lebih tinggi | +1,07R dari 18 posisi | −4,09R dari 33 posisi | +0,156R [−0,007R, +0,324R] |

Pada biaya standar, 2018–2019 memberi +0,06R dari 13 posisi dan 2020–2021 memberi +1,50R dari 5 posisi. Selisih relatif tetap positif saat tiap mata uang penggerak dikeluarkan secara bergiliran. Posisi filter menyentuh stop pada 2 dari 18 posisi, sementara baseline pada 7 dari 33. Dua syarat tetap belum lolos di sampel ini, yaitu jumlah posisi minimal 30 dan interval yang seluruhnya berada di atas nol.

### Pembanding historis tambahan 2014–2017

Periode 6 Januari 2014–29 Desember 2017 ditambahkan setelah melihat bahwa validasi pertama hanya menghasilkan 18 posisi. Aturan seleksi dan skenario biaya tetap sama. Penggabungan 2014–2021 berguna untuk deskripsi lintas periode, dengan interval yang belum memperhitungkan keputusan menambah sampel setelah melihat hasil 2018–2021. Untuk estimasi pendanaan JPY, seri harian BIS baru tersedia mulai 21 September 2016. Bagian sebelum tanggal tersebut memakai seri call rate overnight harian BOJ sebagai proksi pendanaan JPY. Seri proksi ini hanya memengaruhi estimasi swap karena skor netral memakai data pertumbuhan dan inflasi. [Dokumentasi BIS](https://www.bis.org/pages/statistics/cbpol-doc.pdf#page=6) · [Call rate harian BOJ](https://www.stat-search.boj.or.jp/ssi/mtshtml/fm01_d_1_en.html)

```powershell
node scripts/rebuild_macro_foundation.js --as-of=2017-12-31T23:59:59Z --dir=.cache/quiet-anchor/macro-replication-early --fetch
python -X utf8 scripts/validate_quiet_transition.py .cache/quiet-anchor .cache/quiet-anchor/macro-replication-early/normalized.json .cache/quiet-anchor/transition-replication-early --cohort 2014-2017 --rates .cache/quiet-anchor/bis-rates-replication-early-complete.csv --pool-with .cache/quiet-anchor/transition-replication/replication_audit.csv
```

| Periode | Filter minggu tenang, biaya standar | Baseline semua jadwal, biaya standar | Filter dengan biaya lebih tinggi |
|---|---:|---:|---:|
| 2014–2015 | +5,62R / 7 posisi | +2,01R / 25 posisi | +5,46R |
| 2016–2017 | −2,61R / 10 posisi | −4,21R / 30 posisi | −2,81R |
| **2014–2017** | **+3,01R / 17 posisi** | **−2,20R / 55 posisi** | **+2,64R** |
| 2018–2019 | +0,06R / 13 posisi | −1,91R / 23 posisi | −0,26R |
| 2020–2021 | +1,50R / 5 posisi | −1,42R / 10 posisi | +1,34R |
| **2014–2021, gabungan deskriptif** | **+4,57R / 35 posisi** | **−5,54R / 88 posisi** | **+3,72R** |

Pada 2014–2017, tambahan hasil filter terhadap baseline adalah +0,095R per minggu dengan kesempatan, dengan interval 95% [−0,023R, +0,229R]. Selisih tetap positif jika masing-masing mata uang penggerak dikeluarkan bergiliran. Pada gabungan 416 minggu, ada 88 minggu dengan kesempatan baseline. Selisih per kesempatan adalah **+0,115R [ +0,016R, +0,218R ]** dengan biaya standar dan **+0,132R [ +0,032R, +0,237R ]** dengan biaya lebih tinggi. Baseline biaya tinggi menghasilkan −7,93R. Stop tersentuh pada **4/35** posisi filter dan **15/88** posisi baseline pada biaya standar. Arah mingguan sejalan pada **37/62 (59,7%)** saat penggerak tenang dan **65/135 (48,1%)** saat penggerak memiliki High Impact.

Hasil positif pada dua periode empat tahunan menguatkan hipotesis yang sudah dibakukan. Secara terpisah, tiap periode masih memiliki interval yang melintasi nol. Keuntungan pada 2014–2017 sebagian besar muncul pada 2014–2015, dan ada periode rugi 2016–2017. Maka temuan ini mendukung penggunaan netral ketat sebagai kandidat filter riset, dengan validasi lanjutan terkait konsistensi periode dan biaya transaksi riil. Sampel lama hanya menyediakan sekitar empat posisi lolos per tahun pada 28 pair.

---

## 2. Kalender ekonomi Desember 2026

### Peta pair tenang per minggu

**Snapshot 1 Desember 2026, WIB.** Cakupan mencakup 28 pasangan dari USD, EUR, GBP, JPY, CHF, CAD, AUD, dan NZD. Satu mata uang dinilai tenang jika kedua kalender yang dicek menampilkan nol High Impact untuk mata uang itu di minggu tersebut. Medium dan Low masih boleh muncul. Pidato gubernur BOJ pada 24 Desember dihitung terpisah karena sudah tercantum di agenda resmi BOJ dan kalender pembanding belum menampilkannya sebagai High. Tanggal di tabel memakai label Senin–Jumat. Saat menghitung, rilis Sabtu sebelum 05.00 WIB ikut masuk ke minggu sebelumnya. Berita global tanpa kode salah satu dari delapan mata uang berada di luar hitungan. [Kalender bulanan Forex Factory](https://www.forexfactory.com/calendar?month=dec.2026) · [Feed Forex Factory untuk minggu berjalan](https://nfs.faireconomy.media/ff_calendar_thisweek.json) · [Kalender TradingView](https://www.tradingview.com/economic-calendar/) · [Agenda pidato BOJ](https://www.boj.or.jp/en/about/press/)

| Minggu WIB | Mata uang tenang | Pair dengan dua sisi tenang | Pair dengan tepat satu sisi tenang |
|---|---|---|---:|
| 30 Nov–4 Des | GBP, NZD | 1 pair. GBP/NZD | 12 |
| 7–11 Des | EUR, JPY | 1 pair. EUR/JPY | 12 |
| 14–18 Des | CHF | Tidak ada | 7 |
| 21–25 Des (Natal) | EUR, GBP, AUD, NZD, CHF | 10 pair. EUR/GBP, EUR/AUD, EUR/NZD, EUR/CHF, GBP/AUD, GBP/NZD, GBP/CHF, AUD/NZD, AUD/CHF, NZD/CHF | 15 |
| 28 Des–1 Jan (Tahun Baru) | EUR, GBP, AUD, NZD, CAD, CHF, JPY | 21 pair. EUR/GBP, EUR/AUD, EUR/NZD, EUR/CAD, EUR/CHF, EUR/JPY, GBP/AUD, GBP/NZD, GBP/CAD, GBP/CHF, GBP/JPY, AUD/NZD, AUD/CAD, AUD/CHF, AUD/JPY, NZD/CAD, NZD/CHF, NZD/JPY, CAD/CHF, CAD/JPY, CHF/JPY | 7 |

Hasil mencerminkan jadwal yang tampil saat dicek. Dua minggu terakhir masih sementara. Natal 25 Desember dan Tahun Baru 1 Januari punya penyesuaian jam perdagangan. [Jadwal libur CME Group](https://www.cmegroup.com/trading-hours.html?redirect=%2Ftrading_hours%2Ffx-hours.html%23fx)

#### Pair dengan tepat satu sisi tenang

Kolom tengah menunjukkan mata uang yang memenuhi filter. Jadwal lawannya tetap perlu dilihat per tanggal saat menilai jendela eksekusi.

| Minggu WIB | Sisi tenang | Pair |
|---|---|---|
| 30 Nov–4 Des | GBP | EUR/GBP, GBP/AUD, GBP/USD, GBP/CAD, GBP/CHF, GBP/JPY |
| 30 Nov–4 Des | NZD | EUR/NZD, AUD/NZD, NZD/USD, NZD/CAD, NZD/CHF, NZD/JPY |
| 7–11 Des | EUR | EUR/GBP, EUR/AUD, EUR/NZD, EUR/USD, EUR/CAD, EUR/CHF |
| 7–11 Des | JPY | GBP/JPY, AUD/JPY, NZD/JPY, USD/JPY, CAD/JPY, CHF/JPY |
| 14–18 Des | CHF | EUR/CHF, GBP/CHF, AUD/CHF, NZD/CHF, USD/CHF, CAD/CHF, CHF/JPY |
| 21–25 Des (Natal) | EUR | EUR/USD, EUR/CAD, EUR/JPY |
| 21–25 Des (Natal) | GBP | GBP/USD, GBP/CAD, GBP/JPY |
| 21–25 Des (Natal) | AUD | AUD/USD, AUD/CAD, AUD/JPY |
| 21–25 Des (Natal) | NZD | NZD/USD, NZD/CAD, NZD/JPY |
| 21–25 Des (Natal) | CHF | USD/CHF, CAD/CHF, CHF/JPY |
| 28 Des–1 Jan (Tahun Baru) | EUR | EUR/USD |
| 28 Des–1 Jan (Tahun Baru) | GBP | GBP/USD |
| 28 Des–1 Jan (Tahun Baru) | AUD | AUD/USD |
| 28 Des–1 Jan (Tahun Baru) | NZD | NZD/USD |
| 28 Des–1 Jan (Tahun Baru) | CAD | USD/CAD |
| 28 Des–1 Jan (Tahun Baru) | CHF | USD/CHF |
| 28 Des–1 Jan (Tahun Baru) | JPY | USD/JPY |

#### Agenda yang menentukan hasil

- **30 Nov–4 Des.** Forex Factory memberi label Medium pada CPI awal zona euro 1 Desember pukul 17.00 WIB. TradingView memberi label High, sehingga EUR dikeluarkan dari daftar gabungan. Bila hanya memakai Forex Factory, EUR/GBP dan EUR/NZD ikut memenuhi syarat dua sisi. Pidato Ueda sudah berlangsung 30 November pukul 08.05 WIB. CPI Swiss dijadwalkan 2 Desember pukul 14.30 WIB dan NFP AS 4 Desember pukul 20.30 WIB. [Eurostat](https://ec.europa.eu/eurostat/web/products-euro-indicators/w/2-01122026-ap) · [Jadwal BOJ](https://www.boj.or.jp/en/about/calendar/) · [Jadwal CPI Swiss](https://dam-api.bfs.admin.ch/hub/api/dam/assets/36353838/master#page=2) · [Jadwal BLS](https://www.bls.gov/schedule/2026/12_sched.htm)
- **7–11 Des.** EUR dan JPY lolos pada daftar gabungan. Agenda mencakup keputusan RBA 8 Desember, RBNZ dan BoC 9 Desember, FOMC 10 Desember pukul 02.00 WIB, SNB 10 Desember, CPI AS 10 Desember pukul 20.30 WIB, serta GDP Inggris 11 Desember. [Forex Factory minggu 7–11 Des](https://www.forexfactory.com/calendar?week=dec6.2026) · [Jadwal RBNZ](https://www.rbnz.govt.nz/en/news-and-events/how-we-release-information/ocr-decision-dates-and-financial-stability-report-dates-to-feb-2028) · [Jadwal Fed](https://www.federalreserve.gov/newsevents/2026-december.htm) · [Jadwal BLS](https://www.bls.gov/schedule/2026/12_sched.htm)
- **14–18 Des.** Hanya CHF yang lolos. Pada 17 Desember ada GDP Selandia Baru, ketenagakerjaan Australia, serta keputusan BoE dan ECB. Keputusan BoJ jatuh pada 18 Desember dan jamnya masih tentatif pada Forex Factory. [Forex Factory minggu 14–18 Des](https://www.forexfactory.com/calendar?week=dec13.2026) · [Stats NZ](https://www.stats.govt.nz/methods/2026-preview-of-national-accounts-improvements-and-updates/) · [ABS](https://www.abs.gov.au/articles/update-labour-force-modernisation-and-future-release-plans) · [Jadwal BOJ](https://www.boj.or.jp/en/mopo/mpmsche_minu/index.htm)
- **21–25 Des.** USD dan CAD punya rilis pada 23 Desember pukul 20.30 WIB, yaitu Core PCE dan GDP final AS serta GDP bulanan Kanada. Forex Factory memberi JPY nol High pada snapshot ini. Agenda resmi BOJ sudah memuat pidato Ueda 24 Desember, sehingga JPY dikeluarkan dari daftar gabungan. [BEA](https://www.bea.gov/news/schedule/) · [Statistics Canada](https://www150.statcan.gc.ca/n1/daily-quotidien/261130/dq261130b-eng.htm) · [Agenda pidato BOJ](https://www.boj.or.jp/en/about/press/)
- **28 Des–1 Jan.** Risalah FOMC dirilis 31 Desember pukul 02.00 WIB dan ditandai High di Forex Factory. BOJ merilis ringkasan pandangan rapat 28 Desember pukul 06.50 WIB, dengan label Low di Forex Factory. Rilis CPI Swiss untuk bulan Desember terjadwal 5 Januari, sehingga di luar minggu ini. [Forex Factory minggu 28 Des–1 Jan](https://www.forexfactory.com/calendar?week=dec27.2026) · [Jadwal Fed](https://www.federalreserve.gov/newsevents/2026-december.htm) · [Jadwal BOJ](https://www.boj.or.jp/en/mopo/mpmsche_minu/index.htm) · [Jadwal CPI Swiss](https://dam-api.bfs.admin.ch/hub/api/dam/assets/36353838/master#page=2)

---


### Januari – Februari 2027 (Kalender Awal — Jadwal Bank Sentral Resmi)

Karena kalender rilis makro bulanan (NFP, CPI, PMI, GDP) untuk Jan–Feb 2027 belum lengkap diterbitkan oleh penyedia data kalender per 1 Des 2026, daftar di bawah adalah **jadwal resmi rapat suku bunga bank sentral** yang sudah terkunci untuk menentukan mata uang mana yang bebas risiko keputusan suku bunga:

- **Januari 2027:**
  - **Punya rapat suku bunga:** **JPY** (BoJ: 21–22 Jan), **USD** (FOMC: 27 Jan), **CAD** (BoC: 27 Jan).
  - **Bebas rapat suku bunga sepanjang Januari:** **EUR, GBP, CHF, AUD, NZD** *(tetap cek rilis CPI/tenaga kerja bulanan mereka menjelang akhir Desember 2026)*.
- **Februari 2027:**
  - **Punya rapat suku bunga:** **EUR** (ECB: 4 Feb), **GBP** (BoE: 4 Feb), **AUD** (RBA: 9 Feb), **NZD** (RBNZ: 10 Feb).
  - **Bebas rapat suku bunga sepanjang Februari:** **USD, JPY, CHF, CAD** *(tetap cek rilis NFP/CPI/GDP bulanan mereka saat jadwal Februari terbit)*.
