-- Kadın Kuaförü Yönetim Sistemi / PostgreSQL 18 / Son revizyon
-- BOS bir veritabaninda bir kez calistirin (ornegin kadin_kuaforu_v2).
-- Mevcut veritabanini veya tablolari silmez; hata olursa ROLLBACK calistirin.
-- pgAdmin Query Tool: dosyanin tamamini secim yapmadan calistirin.
-- Kurulum icin veritabani sahibi / postgres yetkisi gerekir.

BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL search_path = public, pg_catalog;
SET LOCAL TIME ZONE 'Europe/Istanbul';

-- Aktif randevular icin eszamanli cakismayi engelleyen GiST kısıtları.
CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public;

-- 1. TABLOLAR / PK, FK, UNIQUE, CHECK, DEFAULT
-- IK-02,03: ortak kimlik ve kisi turu.
CREATE TABLE kisi (
    kisi_id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    ad VARCHAR(50) NOT NULL CHECK ((ad COLLATE "C") ~ U&'[^\0009-\000D\001C-\0020\0085\00A0\1680\2000-\200A\2028-\2029\202F\205F\3000]'),
    soyad VARCHAR(50) NOT NULL CHECK ((soyad COLLATE "C") ~ U&'[^\0009-\000D\001C-\0020\0085\00A0\1680\2000-\200A\2028-\2029\202F\205F\3000]'),
    telefon VARCHAR(20) NOT NULL CHECK ((telefon COLLATE "C") ~ U&'[^\0009-\000D\001C-\0020\0085\00A0\1680\2000-\200A\2028-\2029\202F\205F\3000]'),
    kisi_turu CHAR(1) NOT NULL CHECK (kisi_turu IN ('M','P'))
);

-- IK-04,03
CREATE TABLE musteri (
    kisi_id INTEGER PRIMARY KEY REFERENCES kisi(kisi_id) ON DELETE CASCADE,
    kayit_tarihi DATE NOT NULL DEFAULT (timezone('Europe/Istanbul', CURRENT_TIMESTAMP)::date)
);

-- IK-05
CREATE TABLE musteri_not (
    not_id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    musteri_id INTEGER NOT NULL REFERENCES musteri(kisi_id) ON DELETE CASCADE,
    not_icerigi TEXT NOT NULL CHECK ((not_icerigi COLLATE "C") ~ U&'[^\0009-\000D\001C-\0020\0085\00A0\1680\2000-\200A\2028-\2029\202F\205F\3000]'),
    not_zamani TIMESTAMP NOT NULL DEFAULT (timezone('Europe/Istanbul', CURRENT_TIMESTAMP))
);

-- IK-07
CREATE TABLE personel_rol (
    rol_id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    rol_adi VARCHAR(50) NOT NULL UNIQUE CHECK ((rol_adi COLLATE "C") ~ U&'[^\0009-\000D\001C-\0020\0085\00A0\1680\2000-\200A\2028-\2029\202F\205F\3000]')
);

-- IK-06,07,08,03
CREATE TABLE personel (
    kisi_id INTEGER PRIMARY KEY REFERENCES kisi(kisi_id) ON DELETE CASCADE,
    rol_id INTEGER NOT NULL REFERENCES personel_rol(rol_id) ON DELETE RESTRICT,
    ise_baslama_tarihi DATE NOT NULL CHECK (isfinite(ise_baslama_tarihi)),
    isten_ayrilma_tarihi DATE,
    CHECK (isten_ayrilma_tarihi IS NULL OR
        (isfinite(isten_ayrilma_tarihi) AND isten_ayrilma_tarihi >= ise_baslama_tarihi))
);

-- IK-09
CREATE TABLE hizmet_kategori (
    kategori_id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kategori_adi VARCHAR(100) NOT NULL UNIQUE CHECK ((kategori_adi COLLATE "C") ~ U&'[^\0009-\000D\001C-\0020\0085\00A0\1680\2000-\200A\2028-\2029\202F\205F\3000]')
);

-- IK-09,10,11
CREATE TABLE hizmet (
    hizmet_id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kategori_id INTEGER NOT NULL REFERENCES hizmet_kategori(kategori_id) ON DELETE RESTRICT,
    hizmet_adi VARCHAR(100) NOT NULL UNIQUE CHECK ((hizmet_adi COLLATE "C") ~ U&'[^\0009-\000D\001C-\0020\0085\00A0\1680\2000-\200A\2028-\2029\202F\205F\3000]'),
    fiyat NUMERIC(10,2) NOT NULL CHECK (fiyat > 0 AND fiyat <> 'NaN'::numeric),
    sure_dakika INTEGER NOT NULL CHECK (sure_dakika > 0),
    aktif_mi BOOLEAN NOT NULL DEFAULT TRUE
);

-- IK-12,13
CREATE TABLE personel_hizmet (
    personel_id INTEGER REFERENCES personel(kisi_id) ON DELETE CASCADE,
    hizmet_id INTEGER REFERENCES hizmet(hizmet_id) ON DELETE CASCADE,
    PRIMARY KEY (personel_id, hizmet_id)
);

-- IK-14,15: ISO haftanin gunu
CREATE TABLE calisma_saati (
    personel_id INTEGER REFERENCES personel(kisi_id) ON DELETE CASCADE,
    haftanin_gunu INTEGER CHECK (haftanin_gunu BETWEEN 1 AND 7),
    baslangic_saati TIME NOT NULL,
    bitis_saati TIME NOT NULL,
    PRIMARY KEY (personel_id, haftanin_gunu),
    CHECK (baslangic_saati < bitis_saati)
);

-- IK-22,30: sabit ID'ler sonraki kısıtlarda kullanilir.
CREATE TABLE randevu_durum (
    durum_id INTEGER PRIMARY KEY,
    durum_adi VARCHAR(30) NOT NULL UNIQUE CHECK ((durum_adi COLLATE "C") ~ U&'[^\0009-\000D\001C-\0020\0085\00A0\1680\2000-\200A\2028-\2029\202F\205F\3000]')
);

-- IK-16,18,20,22,23
CREATE TABLE randevu (
    randevu_id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    musteri_id INTEGER NOT NULL REFERENCES musteri(kisi_id) ON DELETE RESTRICT,
    personel_id INTEGER NOT NULL REFERENCES personel(kisi_id) ON DELETE RESTRICT,
    durum_id INTEGER NOT NULL DEFAULT 1 REFERENCES randevu_durum(durum_id) ON DELETE RESTRICT,
    baslangic_zamani TIMESTAMP NOT NULL,
    bitis_zamani TIMESTAMP NOT NULL,
    gercek_bitis_zamani TIMESTAMP,
    CHECK (isfinite(baslangic_zamani) AND isfinite(bitis_zamani)),
    CHECK (baslangic_zamani < bitis_zamani),
    CHECK (baslangic_zamani::date = bitis_zamani::date),
    CHECK ((durum_id=2 AND gercek_bitis_zamani IS NOT NULL
              AND isfinite(gercek_bitis_zamani) AND gercek_bitis_zamani >= baslangic_zamani)
           OR (durum_id<>2 AND gercek_bitis_zamani IS NULL)),
    -- [) : bitis dahildir DEGIL; arka arkaya randevuya izin verir.
    CONSTRAINT randevu_personel_cakisma EXCLUDE USING gist
        (personel_id WITH =, tsrange(baslangic_zamani, bitis_zamani, '[)') WITH &&)
        WHERE (durum_id=1),
    CONSTRAINT randevu_musteri_cakisma EXCLUDE USING gist
        (musteri_id WITH =, tsrange(baslangic_zamani, bitis_zamani, '[)') WITH &&)
        WHERE (durum_id=1)
);

-- IK-17,19,21: fiyat ve sure anlik kopyalari
CREATE TABLE randevu_hizmet (
    randevu_id INTEGER REFERENCES randevu(randevu_id) ON DELETE RESTRICT,
    hizmet_id INTEGER REFERENCES hizmet(hizmet_id) ON DELETE RESTRICT,
    uygulanan_fiyat NUMERIC(10,2) NOT NULL CHECK (uygulanan_fiyat > 0 AND uygulanan_fiyat <> 'NaN'::numeric),
    planlanan_sure_dakika INTEGER NOT NULL CHECK (planlanan_sure_dakika > 0),
    PRIMARY KEY (randevu_id, hizmet_id)
);

-- IK-25,30
CREATE TABLE odeme_yontemi (
    yontem_id INTEGER PRIMARY KEY,
    yontem_adi VARCHAR(50) NOT NULL UNIQUE CHECK ((yontem_adi COLLATE "C") ~ U&'[^\0009-\000D\001C-\0020\0085\00A0\1680\2000-\200A\2028-\2029\202F\205F\3000]')
);

-- IK-24,25: UNIQUE NOT NULL sayesinde 1:0..1
CREATE TABLE odeme (
    odeme_id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    randevu_id INTEGER NOT NULL UNIQUE REFERENCES randevu(randevu_id) ON DELETE RESTRICT,
    yontem_id INTEGER NOT NULL REFERENCES odeme_yontemi(yontem_id) ON DELETE RESTRICT,
    tutar NUMERIC(10,2) NOT NULL CHECK (tutar > 0 AND tutar <> 'NaN'::numeric),
    odeme_zamani TIMESTAMP NOT NULL DEFAULT (timezone('Europe/Istanbul', CURRENT_TIMESTAMP))
);

-- İK-26: Tedarikçi telefonu zorunludur, benzersiz olması gerekmez.
CREATE TABLE urun_kategori (
    kategori_id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kategori_adi VARCHAR(100) NOT NULL UNIQUE CHECK ((kategori_adi COLLATE "C") ~ U&'[^\0009-\000D\001C-\0020\0085\00A0\1680\2000-\200A\2028-\2029\202F\205F\3000]')
);
CREATE TABLE tedarikci (
    tedarikci_id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tedarikci_adi VARCHAR(150) NOT NULL UNIQUE CHECK ((tedarikci_adi COLLATE "C") ~ U&'[^\0009-\000D\001C-\0020\0085\00A0\1680\2000-\200A\2028-\2029\202F\205F\3000]'),
    telefon VARCHAR(20) NOT NULL CHECK ((telefon COLLATE "C") ~ U&'[^\0009-\000D\001C-\0020\0085\00A0\1680\2000-\200A\2028-\2029\202F\205F\3000]')
);

-- IK-26,27,28,29
CREATE TABLE urun (
    urun_id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kategori_id INTEGER NOT NULL REFERENCES urun_kategori(kategori_id) ON DELETE RESTRICT,
    tedarikci_id INTEGER NOT NULL REFERENCES tedarikci(tedarikci_id) ON DELETE RESTRICT,
    urun_adi VARCHAR(100) NOT NULL UNIQUE CHECK ((urun_adi COLLATE "C") ~ U&'[^\0009-\000D\001C-\0020\0085\00A0\1680\2000-\200A\2028-\2029\202F\205F\3000]'),
    stok_miktari INTEGER NOT NULL DEFAULT 0 CHECK (stok_miktari >= 0),
    aktif_mi BOOLEAN NOT NULL DEFAULT TRUE,
    CHECK (aktif_mi OR stok_miktari=0)
);

-- IK-08,28,29
CREATE TABLE stok_hareket (
    hareket_id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    urun_id INTEGER NOT NULL REFERENCES urun(urun_id) ON DELETE RESTRICT,
    personel_id INTEGER NOT NULL REFERENCES personel(kisi_id) ON DELETE RESTRICT,
    hareket_turu VARCHAR(10) NOT NULL CHECK (hareket_turu IN ('Giriş','Çıkış')),
    miktar INTEGER NOT NULL CHECK (miktar > 0),
    hareket_zamani TIMESTAMP NOT NULL DEFAULT (timezone('Europe/Istanbul', CURRENT_TIMESTAMP))
);

-- FK aramalari / silme kontrolleri icin yardimci indeksler.
CREATE INDEX ix_musteri_not_musteri ON musteri_not(musteri_id);
CREATE INDEX ix_personel_rol ON personel(rol_id);
CREATE INDEX ix_hizmet_kategori ON hizmet(kategori_id);
CREATE INDEX ix_personel_hizmet_hizmet ON personel_hizmet(hizmet_id);
CREATE INDEX ix_randevu_musteri ON randevu(musteri_id);
CREATE INDEX ix_randevu_personel ON randevu(personel_id);
CREATE INDEX ix_randevu_durum ON randevu(durum_id);
CREATE INDEX ix_randevu_hizmet_hizmet ON randevu_hizmet(hizmet_id);
CREATE INDEX ix_odeme_yontem ON odeme(yontem_id);
CREATE INDEX ix_urun_kategori ON urun(kategori_id);
CREATE INDEX ix_urun_tedarikci ON urun(tedarikci_id);
CREATE INDEX ix_stok_hareket_urun ON stok_hareket(urun_id);
CREATE INDEX ix_stok_hareket_personel ON stok_hareket(personel_id);

-- 2. UYGULAMADA KULLANILACAK NORMAL FONKSIYONLAR (6 adet)
-- F01: Kisi ve Musteri tek transaction icinde olusturulur; yeni kisi_id doner.
CREATE FUNCTION musteri_ekle(p_ad TEXT, p_soyad TEXT, p_telefon TEXT)
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE v_id INTEGER;
BEGIN
    PERFORM pg_advisory_xact_lock(20261207, 211);
    INSERT INTO kisi(ad,soyad,telefon,kisi_turu)
    VALUES (p_ad,p_soyad,p_telefon,'M') RETURNING kisi_id INTO v_id;
    INSERT INTO musteri(kisi_id) VALUES(v_id);
    RETURN v_id;
END;
$$;

-- F02: Kisi ve Personel tek transaction icinde olusturulur.
CREATE FUNCTION personel_ekle(p_ad TEXT, p_soyad TEXT, p_telefon TEXT,
                              p_rol_id INTEGER, p_ise_baslama DATE)
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE v_id INTEGER;
BEGIN
    PERFORM pg_advisory_xact_lock(20261207, 211);
    INSERT INTO kisi(ad,soyad,telefon,kisi_turu)
    VALUES(p_ad,p_soyad,p_telefon,'P') RETURNING kisi_id INTO v_id;
    INSERT INTO personel(kisi_id,rol_id,ise_baslama_tarihi)
    VALUES(v_id,p_rol_id,p_ise_baslama);
    RETURN v_id;
END;
$$;

-- F04: Guncel hizmet tarifesi degil, randevuda saklanan fiyatlar.
CREATE FUNCTION randevu_toplam_tutar(p_randevu_id INTEGER)
RETURNS NUMERIC LANGUAGE sql STABLE
SET search_path = pg_catalog, public, pg_temp AS $$
    SELECT COALESCE(sum(uygulanan_fiyat),0::numeric)
    FROM randevu_hizmet WHERE randevu_id=p_randevu_id;
$$;

-- F05: Randevuda saklanan toplam planlanan dakika.
CREATE FUNCTION randevu_toplam_sure(p_randevu_id INTEGER)
RETURNS BIGINT LANGUAGE sql STABLE
SET search_path = pg_catalog, public, pg_temp AS $$
    SELECT COALESCE(sum(planlanan_sure_dakika),0::bigint)
    FROM randevu_hizmet WHERE randevu_id=p_randevu_id;
$$;

-- F03: Bos/tekrarli/gecersiz hizmet listesini reddeder. Tum kayitlar atomiktir.
CREATE FUNCTION randevu_olustur(p_musteri_id INTEGER, p_personel_id INTEGER,
    p_baslangic TIMESTAMP, p_hizmetler INTEGER[])
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE v_id INTEGER; v_sure BIGINT; v_adet BIGINT; v_hizmet INTEGER;
BEGIN
    PERFORM pg_advisory_xact_lock(20261207, 211);
    IF COALESCE(cardinality(p_hizmetler),0)=0 THEN
        RAISE EXCEPTION 'En az bir hizmet seçilmelidir.';
    END IF;
    IF cardinality(p_hizmetler) <> (SELECT count(DISTINCT x) FROM unnest(p_hizmetler) AS u(x)) THEN
        RAISE EXCEPTION 'Hizmet listesinde tekrar veya NULL olamaz.';
    END IF;
    SELECT count(*),sum(sure_dakika) INTO v_adet,v_sure
    FROM hizmet WHERE hizmet_id=ANY(p_hizmetler) AND aktif_mi;
    IF v_adet <> cardinality(p_hizmetler) THEN
        RAISE EXCEPTION 'Seçilen hizmetlerden biri mevcut değil veya pasif.';
    END IF;
    IF p_baslangic IS NULL OR NOT isfinite(p_baslangic) THEN
        RAISE EXCEPTION 'Geçerli başlangıç zamanı gereklidir.';
    END IF;
    IF v_sure >= 1440 THEN RAISE EXCEPTION 'Randevu aynı gün içinde bitmelidir.'; END IF;
    INSERT INTO randevu(musteri_id,personel_id,baslangic_zamani,bitis_zamani)
    VALUES(p_musteri_id,p_personel_id,p_baslangic,p_baslangic+v_sure*interval '1 minute')
    RETURNING randevu_id INTO v_id;
    FOREACH v_hizmet IN ARRAY p_hizmetler LOOP
        -- Snapshot degerlerini BEFORE INSERT trigger'i kendisi doldurur.
        INSERT INTO randevu_hizmet(randevu_id,hizmet_id) VALUES(v_id,v_hizmet);
    END LOOP;
    RETURN v_id;
END;
$$;

-- F06: Tamamlanmis ancak henuz odemesi yapilmamis randevulari listeler.
CREATE FUNCTION odeme_bekleyenler()
RETURNS TABLE (randevu_id INTEGER, musteri_id INTEGER, ad VARCHAR(50),
    soyad VARCHAR(50), baslangic_zamani TIMESTAMP, toplam_tutar NUMERIC)
LANGUAGE sql STABLE
SET search_path = pg_catalog, public, pg_temp AS $$
    SELECT r.randevu_id, r.musteri_id, k.ad, k.soyad,
           r.baslangic_zamani, randevu_toplam_tutar(r.randevu_id)
    FROM randevu r JOIN kisi k ON k.kisi_id = r.musteri_id
    LEFT JOIN odeme o ON o.randevu_id = r.randevu_id
    WHERE r.durum_id = 2 AND o.odeme_id IS NULL
    ORDER BY r.baslangic_zamani, r.randevu_id;
$$;

-- 3. ORNEK BASLANGIC VERILERI (gecmis kayit aktarimi)
-- Tarihsel randevu, canli kurallar devreye girmeden bir defa aktarilir.
-- Tablolarin PK/FK/CHECK/UNIQUE/EXCLUDE kısıtları bu sirada da etkindir.
-- Bu bolum uygulamada tekrar calistirilmaz; tetikleyiciler sonradan devre disi birakilmaz.
INSERT INTO randevu_durum VALUES (1,'Aktif'),(2,'Tamamlandı'),(3,'İptal Edildi');
INSERT INTO odeme_yontemi VALUES (1,'Nakit'),(2,'Kredi/Banka Kartı'),(3,'Havale/EFT');
INSERT INTO personel_rol(rol_adi) VALUES ('Kuaför'),('Güzellik Uzmanı'),('Yönetici');
INSERT INTO hizmet_kategori(kategori_adi) VALUES ('Saç'),('Tırnak');
INSERT INTO hizmet(kategori_id,hizmet_adi,fiyat,sure_dakika) VALUES
    (1,'Saç Kesimi',500.00,30),(1,'Saç Boyama',1500.00,90),
    (1,'Fön',350.00,30),(2,'Manikür',450.00,45);
INSERT INTO urun_kategori(kategori_adi) VALUES ('Saç Bakımı'),('Saç Boyası');
INSERT INTO tedarikci(tedarikci_adi,telefon) VALUES
    ('Örnek Kozmetik','00000000000'),('Örnek Bakım','00000000001');
INSERT INTO urun(kategori_id,tedarikci_id,urun_adi) VALUES
    (1,1,'Şampuan'),(2,2,'Saç Boyası'),(1,1,'Saç Kremi');

DO $$
DECLARE m1 INTEGER; m2 INTEGER; m3 INTEGER; p1 INTEGER; p2 INTEGER;
        v_gecmis TIMESTAMP; v_id INTEGER;
BEGIN
    m1:=musteri_ekle('Ayşe','Yılmaz','05000000001');
    m2:=musteri_ekle('Zeynep','Kaya','05000000002');
    m3:=musteri_ekle('Elif','Demir','05000000003');
    p1:=personel_ekle('Ece','Aydın','05000000011',1,CURRENT_DATE-180);
    p2:=personel_ekle('Deniz','Ak','05000000012',2,CURRENT_DATE-150);
    UPDATE musteri SET kayit_tarihi=CURRENT_DATE-30 WHERE kisi_id IN (m1,m2,m3);
    INSERT INTO musteri_not(musteri_id,not_icerigi) VALUES(m1,'Saç kesimi tercihi: omuz hizası.');
    INSERT INTO personel_hizmet VALUES(p1,1),(p1,2),(p1,3),(p2,4);
    INSERT INTO calisma_saati(personel_id,haftanin_gunu,baslangic_saati,bitis_saati)
        SELECT p,gun,TIME '09:00',TIME '19:00'
        FROM unnest(ARRAY[p1,p2]) AS a(p) CROSS JOIN generate_series(1,7) AS g(gun);
    -- Dune ait, kurallarla tutarli tamamlanmis ornek randevu.
    v_gecmis := (CURRENT_DATE-1)+TIME '10:00';
    INSERT INTO randevu(musteri_id,personel_id,durum_id,baslangic_zamani,bitis_zamani,gercek_bitis_zamani)
        VALUES(m1,p1,2,v_gecmis,v_gecmis+interval '30 minutes',v_gecmis+interval '25 minutes')
        RETURNING randevu_id INTO v_id;
    INSERT INTO randevu_hizmet VALUES(v_id,1,500,30);
    -- Odeme bekleyen ikinci tarihsel ornek (F06 ekrani icin).
    INSERT INTO randevu(musteri_id,personel_id,durum_id,baslangic_zamani,bitis_zamani,gercek_bitis_zamani)
        VALUES(m3,p2,2,v_gecmis,v_gecmis+interval '45 minutes',v_gecmis+interval '40 minutes')
        RETURNING randevu_id INTO v_id;
    INSERT INTO randevu_hizmet VALUES(v_id,4,450,45);
END;
$$;

-- 4. TRIGGER FONKSIYONLARI
-- Tetikleyici fonksiyonlari normal 6 fonksiyona dahil DEGILDIR.
-- Tek subeli kucuk uygulamada eszamanli capraz tablo kontrollerini sade tutmak icin
-- yazma islemleri transaction duzeyinde siralanir. READ COMMITTED kullanilir.
CREATE FUNCTION trg_yazma_kilidi() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
    IF current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION 'Kuaför yazma işlemlerinde READ COMMITTED kullanılmalıdır.';
    END IF;
    PERFORM pg_advisory_xact_lock(20261207, 211);
    RETURN NULL;
END;
$$;

-- IK-30: belirtilen alanlar UPDATE ile degistirilemez (birlesik PK dahil).
CREATE FUNCTION trg_sabit_alanlar() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE v_alan TEXT;
BEGIN
    FOREACH v_alan IN ARRAY TG_ARGV LOOP
        IF (to_jsonb(NEW)->v_alan) IS DISTINCT FROM (to_jsonb(OLD)->v_alan) THEN
            RAISE EXCEPTION '%.% değiştirilemez.',TG_TABLE_NAME,v_alan;
        END IF;
    END LOOP;
    RETURN NEW;
END;
$$;

-- Sabit referans verisi / degistirilemeyen gecmis kayitlar.
CREATE FUNCTION trg_islem_yasak() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
    RAISE EXCEPTION '% tablosunda % işlemi yasaktır.',TG_TABLE_NAME,TG_OP;
END;
$$;

-- IK-03: alt tipin kisi_turu ile uyumunu hemen kontrol et.
CREATE FUNCTION trg_alt_tur() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE v_tur CHAR(1);
BEGIN
    SELECT kisi_turu INTO v_tur FROM kisi WHERE kisi_id=NEW.kisi_id;
    IF NOT FOUND OR v_tur::text IS DISTINCT FROM TG_ARGV[0] THEN
        RAISE EXCEPTION 'Kişi türü % alt varlığı ile uyumlu değil.',TG_TABLE_NAME;
    END IF;
    IF TG_TABLE_NAME='musteri' THEN
        NEW.kayit_tarihi:=timezone('Europe/Istanbul',clock_timestamp())::date;
    END IF;
    RETURN NEW;
END;
$$;

-- IK-03: tam VE ayrik kalitim. Transaction sonundaki nihai durum kontrol edilir.
-- Parent/child ayni transaction'da eklenebilir veya cascade ile birlikte silinebilir.
CREATE FUNCTION trg_kalitim_butunlugu() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE v_id INTEGER; v_tur CHAR(1); v_m BOOLEAN; v_p BOOLEAN;
BEGIN
    v_id:=CASE WHEN TG_OP='DELETE' THEN OLD.kisi_id ELSE NEW.kisi_id END;
    SELECT kisi_turu INTO v_tur FROM kisi WHERE kisi_id=v_id;
    IF NOT FOUND THEN RETURN NULL; END IF;
    SELECT EXISTS(SELECT 1 FROM musteri WHERE kisi_id=v_id),
           EXISTS(SELECT 1 FROM personel WHERE kisi_id=v_id) INTO v_m,v_p;
    IF NOT ((v_tur='M' AND v_m AND NOT v_p) OR (v_tur='P' AND v_p AND NOT v_m)) THEN
        RAISE EXCEPTION 'Tam ve ayrık kalıtım ihlali: kisi_id=%',v_id;
    END IF;
    RETURN NULL;
END;
$$;

-- IK-05: not zamani olusturulma anidir; icerik degistiginde tarih korunur.
CREATE FUNCTION trg_not_zamani() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
    NEW.not_zamani:=timezone('Europe/Istanbul',clock_timestamp());
    RETURN NEW;
END;
$$;

-- İK-06: Gelecekte ayrılma yok; geçerli tarih düzeltmelerine izin verilir.
CREATE FUNCTION trg_personel_ayrilma() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
    -- İşe başlama tarihi düzeltmesi, mevcut randevu ve stok kayıtlarını bozmamalı.
    IF TG_OP = 'UPDATE' THEN
        IF NEW.ise_baslama_tarihi IS DISTINCT FROM OLD.ise_baslama_tarihi THEN
            IF EXISTS (SELECT 1 FROM randevu
                       WHERE personel_id = NEW.kisi_id
                         AND baslangic_zamani::date < NEW.ise_baslama_tarihi) THEN
                RAISE EXCEPTION 'İşe başlama tarihi mevcut randevu kayıtlarından sonra olamaz.';
            END IF;
            IF EXISTS (SELECT 1 FROM stok_hareket
                       WHERE personel_id = NEW.kisi_id
                         AND hareket_zamani::date < NEW.ise_baslama_tarihi) THEN
                RAISE EXCEPTION 'İşe başlama tarihi mevcut stok hareketlerinden sonra olamaz.';
            END IF;
        END IF;
    END IF;

    -- NULL: ayrılma kaydı yok. Hatalı ayrılma kaydı geri alınabilir.
    IF NEW.isten_ayrilma_tarihi IS NULL THEN
        RETURN NEW;
    END IF;
    IF NEW.isten_ayrilma_tarihi > timezone('Europe/Istanbul', clock_timestamp())::date THEN
        RAISE EXCEPTION 'İşten ayrılma tarihi gelecekte olamaz.';
    END IF;
    -- İşe başlama ve ayrılma tarihlerinin sırası tablo CHECK kısıtı ile korunur.
    IF TG_OP = 'UPDATE' THEN
        IF NEW.isten_ayrilma_tarihi IS NOT DISTINCT FROM OLD.isten_ayrilma_tarihi THEN
            RETURN NEW;
        END IF;
    END IF;
    IF EXISTS (SELECT 1 FROM randevu
               WHERE personel_id = NEW.kisi_id AND durum_id = 1) THEN
        RAISE EXCEPTION 'Aktif randevular sonuçlandırılmadan personel işten ayrılamaz.';
    END IF;
    RETURN NEW;
END;
$$;

-- IK-13: aktif randevuda gereken uzmanlik kaldirilamaz.
CREATE FUNCTION trg_uzmanlik_silme() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM randevu r JOIN randevu_hizmet rh USING(randevu_id)
        WHERE r.personel_id=OLD.personel_id AND rh.hizmet_id=OLD.hizmet_id AND r.durum_id=1) THEN
        RAISE EXCEPTION 'Uzmanlık aktif randevuda kullanılıyor.';
    END IF;
    RETURN OLD;
END;
$$;

-- IK-15: haftalik programin degismesi aktif randevulari bozamaz.
CREATE FUNCTION trg_calisma_kontrol() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
    IF TG_OP='DELETE' THEN
        IF EXISTS (SELECT 1 FROM randevu r WHERE r.personel_id=OLD.personel_id AND r.durum_id=1
            AND extract(isodow FROM r.baslangic_zamani)=OLD.haftanin_gunu) THEN
            RAISE EXCEPTION 'Bu gün aktif randevu bulunduğundan çalışma saati silinemez.';
        END IF;
        RETURN OLD;
    END IF;
    IF EXISTS (SELECT 1 FROM randevu r WHERE r.personel_id=OLD.personel_id AND r.durum_id=1
        AND extract(isodow FROM r.baslangic_zamani)=OLD.haftanin_gunu
        AND (r.baslangic_zamani::time < NEW.baslangic_saati OR r.bitis_zamani::time > NEW.bitis_saati)) THEN
        RAISE EXCEPTION 'Yeni çalışma saatleri aktif randevuya uygun değil.';
    END IF;
    RETURN NEW;
END;
$$;

-- IK-06,16,18,20,21,22,23: randevu kontrolu ve durum gecisleri.
CREATE FUNCTION trg_randevu_kontrol() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE v_sure BIGINT; v_zaman TIMESTAMP;
BEGIN
    IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Randevular silinemez; iptal edilebilir.'; END IF;
    v_zaman:=timezone('Europe/Istanbul',statement_timestamp());
    IF TG_OP='INSERT' THEN
        IF NEW.durum_id IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'Yeni randevu Aktif olmalıdır.'; END IF;
        NEW.gercek_bitis_zamani:=NULL;
    ELSE
        IF OLD.durum_id<>1 THEN RAISE EXCEPTION 'Tamamlanmış veya iptal edilmiş randevu değiştirilemez.'; END IF;
        IF NEW.randevu_id IS DISTINCT FROM OLD.randevu_id OR NEW.musteri_id IS DISTINCT FROM OLD.musteri_id
           OR NEW.personel_id IS DISTINCT FROM OLD.personel_id THEN
            RAISE EXCEPTION 'Randevu kimliği, müşteri ve personel değiştirilemez.';
        END IF;
        IF NEW.gercek_bitis_zamani IS DISTINCT FROM OLD.gercek_bitis_zamani THEN
            RAISE EXCEPTION 'Gerçek bitiş zamanı otomatik belirlenir.';
        END IF;
        IF NEW.durum_id IS DISTINCT FROM OLD.durum_id THEN
            IF NEW.durum_id IS NULL OR NEW.durum_id NOT IN (2,3) THEN
                RAISE EXCEPTION 'Geçersiz randevu durum geçişi.';
            END IF;
            IF NEW.baslangic_zamani IS DISTINCT FROM OLD.baslangic_zamani OR NEW.bitis_zamani IS DISTINCT FROM OLD.bitis_zamani THEN
                RAISE EXCEPTION 'Durum ve randevu zamanı aynı işlemde değiştirilemez.';
            END IF;
            IF NEW.durum_id=2 THEN
                IF v_zaman < OLD.baslangic_zamani THEN RAISE EXCEPTION 'Randevu başlamadan tamamlanamaz.'; END IF;
                NEW.gercek_bitis_zamani:=timezone('Europe/Istanbul',clock_timestamp());
            END IF;
            RETURN NEW;
        END IF;
        IF NEW.bitis_zamani IS DISTINCT FROM OLD.bitis_zamani THEN
            RAISE EXCEPTION 'Planlanan bitiş doğrudan değiştirilemez.';
        END IF;
        IF NEW.baslangic_zamani IS NOT DISTINCT FROM OLD.baslangic_zamani THEN RETURN NEW; END IF;
        v_sure:=randevu_toplam_sure(OLD.randevu_id);
        IF v_sure<=0 THEN RAISE EXCEPTION 'Hizmetsiz randevu yeniden planlanamaz.'; END IF;
        NEW.bitis_zamani:=NEW.baslangic_zamani+v_sure*interval '1 minute';
    END IF;
    IF NEW.baslangic_zamani IS NULL OR NEW.bitis_zamani IS NULL OR
        NOT isfinite(NEW.baslangic_zamani) OR NOT isfinite(NEW.bitis_zamani) OR
        NEW.baslangic_zamani < v_zaman THEN
        RAISE EXCEPTION 'Randevu geçmişte veya geçersiz bir zamanda olamaz.';
    END IF;
    IF NEW.bitis_zamani<=NEW.baslangic_zamani OR NEW.baslangic_zamani::date<>NEW.bitis_zamani::date THEN
        RAISE EXCEPTION 'Randevu aynı gün içinde, pozitif süreyle bitmelidir.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM personel p WHERE p.kisi_id=NEW.personel_id
        AND p.isten_ayrilma_tarihi IS NULL AND p.ise_baslama_tarihi<=NEW.baslangic_zamani::date) THEN
        RAISE EXCEPTION 'Personel çalışmıyor veya işe başlama tarihi randevuya uygun değil.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM calisma_saati c WHERE c.personel_id=NEW.personel_id
        AND c.haftanin_gunu=extract(isodow FROM NEW.baslangic_zamani)
        AND c.baslangic_saati<=NEW.baslangic_zamani::time AND c.bitis_saati>=NEW.bitis_zamani::time) THEN
        RAISE EXCEPTION 'Randevu personelin çalışma saatleri dışında.';
    END IF;
    -- Personel/musteri cakismalari EXCLUDE kısıtları tarafindan engellenir.
    RETURN NEW;
END;
$$;

-- IK-17,19,21: snapshot otomatik kaydedilir; mevcut tamamlanmis paket genisletilemez.
CREATE FUNCTION trg_randevu_hizmet_kontrol() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE v_r randevu%ROWTYPE; v_h hizmet%ROWTYPE; v_sure BIGINT;
BEGIN
    IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Randevu hizmetleri değiştirilemez veya silinemez.'; END IF;
    SELECT * INTO v_r FROM randevu WHERE randevu_id=NEW.randevu_id;
    IF NOT FOUND OR v_r.durum_id<>1 THEN RAISE EXCEPTION 'Geçerli aktif randevu bulunamadı.'; END IF;
    SELECT * INTO v_h FROM hizmet WHERE hizmet_id=NEW.hizmet_id;
    IF NOT FOUND OR NOT v_h.aktif_mi THEN RAISE EXCEPTION 'Hizmet pasif veya mevcut değil.'; END IF;
    IF NOT EXISTS (SELECT 1 FROM personel_hizmet WHERE personel_id=v_r.personel_id AND hizmet_id=NEW.hizmet_id) THEN
        RAISE EXCEPTION 'Personelin seçilen hizmet için uzmanlığı yok.';
    END IF;
    NEW.uygulanan_fiyat:=v_h.fiyat;
    NEW.planlanan_sure_dakika:=v_h.sure_dakika;
    -- Olusmus randevuda kayitli surelerin toplami zaten ayrilmis sureye esittir.
    -- Pozitif sureli baska hizmet eklenirse bu kontrol islemi reddeder.
    SELECT COALESCE(sum(planlanan_sure_dakika),0) INTO v_sure
        FROM randevu_hizmet WHERE randevu_id=NEW.randevu_id;
    IF (v_sure+NEW.planlanan_sure_dakika)*interval '1 minute' > v_r.bitis_zamani-v_r.baslangic_zamani THEN
        RAISE EXCEPTION 'Randevu hizmet paketi kapalı veya ayrılan süre yetersiz.';
    END IF;
    RETURN NEW;
END;
$$;

-- IK-17,18,19: transaction sonunda en az bir hizmet ve dogru toplam sure.
CREATE FUNCTION trg_randevu_butunlugu() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE v_r randevu%ROWTYPE; v_sure BIGINT; v_tutar NUMERIC;
BEGIN
    SELECT * INTO v_r FROM randevu WHERE randevu_id=NEW.randevu_id;
    IF NOT FOUND THEN RETURN NULL; END IF;
    SELECT COALESCE(sum(planlanan_sure_dakika),0),COALESCE(sum(uygulanan_fiyat),0)
        INTO v_sure,v_tutar FROM randevu_hizmet WHERE randevu_id=v_r.randevu_id;
    IF v_sure<=0 OR v_r.bitis_zamani-v_r.baslangic_zamani<>v_sure*interval '1 minute' THEN
        RAISE EXCEPTION 'Randevu % için en az bir hizmet ve doğru toplam süre zorunludur.',v_r.randevu_id;
    END IF;
    IF v_tutar>99999999.99 THEN RAISE EXCEPTION 'Toplam tutar ödeme veri tipi sınırını aşıyor.'; END IF;
    IF v_r.durum_id=1 AND EXISTS (
        SELECT 1 FROM randevu_hizmet rh WHERE rh.randevu_id=v_r.randevu_id
        AND NOT EXISTS (SELECT 1 FROM personel_hizmet ph WHERE ph.personel_id=v_r.personel_id AND ph.hizmet_id=rh.hizmet_id)) THEN
        RAISE EXCEPTION 'Aktif randevuda uzmanlık eksik.';
    END IF;
    RETURN NULL;
END;
$$;

-- IK-24,25: tutar ve zaman otomatik; sadece yontem duzeltilebilir.
CREATE FUNCTION trg_odeme_kontrol() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
    IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Ödeme kayıtları silinemez.'; END IF;
    IF TG_OP='UPDATE' THEN
        IF NEW.odeme_id IS DISTINCT FROM OLD.odeme_id OR NEW.randevu_id IS DISTINCT FROM OLD.randevu_id
            OR NEW.tutar IS DISTINCT FROM OLD.tutar OR NEW.odeme_zamani IS DISTINCT FROM OLD.odeme_zamani THEN
            RAISE EXCEPTION 'Ödemenin yalnızca yöntemi değiştirilebilir.';
        END IF;
        RETURN NEW;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM randevu WHERE randevu_id=NEW.randevu_id AND durum_id=2) THEN
        RAISE EXCEPTION 'Yalnızca tamamlanmış randevuya ödeme eklenebilir.';
    END IF;
    NEW.tutar:=randevu_toplam_tutar(NEW.randevu_id);
    IF NEW.tutar<=0 THEN RAISE EXCEPTION 'Ödeme tutarı pozitif olmalıdır.'; END IF;
    NEW.odeme_zamani:=timezone('Europe/Istanbul',clock_timestamp());
    RETURN NEW;
END;
$$;

-- İK-27,28: Yeni ürün sıfır stokla açılır; stok varken pasife alınamaz.
-- Aynı kuralların temel veri bütünlüğü CHECK kısıtlarıyla da korunur.
CREATE FUNCTION trg_urun_baslangic() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
    IF TG_OP = 'INSERT' AND NEW.stok_miktari IS DISTINCT FROM 0 THEN
        RAISE EXCEPTION 'Yeni ürün sıfır stokla oluşturulmalıdır.';
    END IF;
    IF NEW.aktif_mi = FALSE AND NEW.stok_miktari <> 0 THEN
        RAISE EXCEPTION 'Stok miktarı sıfır olmayan ürün pasife alınamaz.';
    END IF;
    RETURN NEW;
END;
$$;

-- İK-28,29: Yalnızca çalışan personel hareket ekler; zaman otomatik kaydedilir.
CREATE FUNCTION trg_stok_hareket_kontrol() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
    IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Stok hareketleri değiştirilemez veya silinemez.'; END IF;
    IF NOT EXISTS (SELECT 1 FROM personel WHERE kisi_id=NEW.personel_id
        AND isten_ayrilma_tarihi IS NULL AND ise_baslama_tarihi<=timezone('Europe/Istanbul',clock_timestamp())::date) THEN
        RAISE EXCEPTION 'Stok hareketini çalışan bir personel yapmalıdır.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM urun WHERE urun_id=NEW.urun_id AND aktif_mi) THEN
        RAISE EXCEPTION 'Pasif veya mevcut olmayan ürüne stok hareketi eklenemez.';
    END IF;
    NEW.hareket_zamani:=timezone('Europe/Istanbul',clock_timestamp());
    RETURN NEW;
END;
$$;

-- IK-29: yalnizca gercekten INSERT edilen hareket icin atomik stok degisikligi.
-- AFTER INSERT kullanimi, ON CONFLICT DO NOTHING ile hayali stok artisini engeller.
-- App rolu stok_miktari UPDATE yetkisine sahip degildir; trigger sahibi adina calisir.
CREATE FUNCTION trg_stok_guncelle() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE v_fark BIGINT;
BEGIN
    v_fark:=CASE WHEN NEW.hareket_turu='Giriş' THEN NEW.miktar::bigint ELSE -NEW.miktar::bigint END;
    UPDATE urun SET stok_miktari=(stok_miktari::bigint+v_fark)::integer
    WHERE urun_id=NEW.urun_id AND aktif_mi
        AND stok_miktari::bigint+v_fark BETWEEN 0 AND 2147483647;
    IF NOT FOUND THEN RAISE EXCEPTION 'Yetersiz stok, pasif ürün veya stok sayısı sınırı.'; END IF;
    RETURN NULL;
END;
$$;

-- IK-29: transaction sonunda stok bakiyesi hareketlerin toplamiyla ayni olmalidir.
-- Dogrudan hatali stok UPDATE islemi, sahibi tarafindan yapilsa dahi reddedilir.
CREATE FUNCTION trg_stok_butunlugu() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE v_stok INTEGER; v_toplam BIGINT;
BEGIN
    SELECT stok_miktari INTO v_stok FROM urun WHERE urun_id=NEW.urun_id;
    IF NOT FOUND THEN RETURN NULL; END IF;
    SELECT COALESCE(sum(CASE WHEN hareket_turu='Giriş' THEN miktar::bigint ELSE -miktar::bigint END),0)
    INTO v_toplam FROM stok_hareket WHERE urun_id=NEW.urun_id;
    IF v_stok<>v_toplam THEN RAISE EXCEPTION 'Stok doğrudan değiştirilemez; stok hareketi oluşturun.'; END IF;
    RETURN NULL;
END;
$$;

-- 5. TRIGGER TANIMLAMALARI
-- 5.1. Ortak tetikleyiciler (her tablo icin ayri PostgreSQL trigger nesnesi).
-- Tum tablolarda yazma islemleri ayni transaction kilidini kullanir.
DO $$
DECLARE tablo TEXT;
BEGIN
    FOREACH tablo IN ARRAY ARRAY[
        'kisi','musteri','musteri_not','personel_rol','personel',
        'hizmet_kategori','hizmet','personel_hizmet','calisma_saati',
        'randevu_durum','randevu','randevu_hizmet','odeme_yontemi',
        'odeme','urun_kategori','tedarikci','urun','stok_hareket'
    ] LOOP
        EXECUTE format('CREATE TRIGGER t00_yazma_kilidi
            BEFORE INSERT OR UPDATE OR DELETE ON %I
            FOR EACH STATEMENT EXECUTE FUNCTION trg_yazma_kilidi()', tablo);
    END LOOP;
END;
$$;

-- Degistirilemeyen alanlar: tablo ve alan listesi bir yerde tanimlanir.
DO $$
DECLARE kayit RECORD; argumanlar TEXT;
BEGIN
    FOR kayit IN SELECT * FROM (VALUES
        ('kisi', ARRAY['kisi_id', 'kisi_turu']),
        ('musteri', ARRAY['kisi_id', 'kayit_tarihi']),
        ('musteri_not', ARRAY['not_id', 'musteri_id', 'not_zamani']),
        ('personel_rol', ARRAY['rol_id']),
        ('personel', ARRAY['kisi_id']),
        ('hizmet_kategori', ARRAY['kategori_id']),
        ('hizmet', ARRAY['hizmet_id']),
        ('personel_hizmet', ARRAY['personel_id', 'hizmet_id']),
        ('calisma_saati', ARRAY['personel_id', 'haftanin_gunu']),
        ('urun_kategori', ARRAY['kategori_id']),
        ('tedarikci', ARRAY['tedarikci_id']),
        ('urun', ARRAY['urun_id'])
    ) AS v(tablo, alanlar) LOOP
        SELECT string_agg(quote_literal(alan), ', ' ORDER BY sira)
        INTO argumanlar
        FROM unnest(kayit.alanlar) WITH ORDINALITY AS a(alan, sira);
        EXECUTE format('CREATE TRIGGER t10_sabit_alanlar BEFORE UPDATE ON %I
            FOR EACH ROW EXECUTE FUNCTION trg_sabit_alanlar(%s)',
            kayit.tablo, argumanlar);
    END LOOP;
END;
$$;

-- 5.2. Varliga ozel is kurali tetikleyicileri.
CREATE TRIGGER t20_musteri_tur BEFORE INSERT ON musteri
    FOR EACH ROW EXECUTE FUNCTION trg_alt_tur('M');
CREATE TRIGGER t20_personel_tur BEFORE INSERT ON personel
    FOR EACH ROW EXECUTE FUNCTION trg_alt_tur('P');
CREATE CONSTRAINT TRIGGER t90_kisi_kalitim AFTER INSERT OR UPDATE OR DELETE ON kisi
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION trg_kalitim_butunlugu();
CREATE CONSTRAINT TRIGGER t90_musteri_kalitim AFTER INSERT OR UPDATE OR DELETE ON musteri
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION trg_kalitim_butunlugu();
CREATE CONSTRAINT TRIGGER t90_personel_kalitim AFTER INSERT OR UPDATE OR DELETE ON personel
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION trg_kalitim_butunlugu();
CREATE TRIGGER t20_not_zamani BEFORE INSERT ON musteri_not
    FOR EACH ROW EXECUTE FUNCTION trg_not_zamani();
CREATE TRIGGER t20_personel_ayrilma BEFORE INSERT OR UPDATE ON personel
    FOR EACH ROW EXECUTE FUNCTION trg_personel_ayrilma();
CREATE TRIGGER t20_uzmanlik_silme BEFORE DELETE ON personel_hizmet
    FOR EACH ROW EXECUTE FUNCTION trg_uzmanlik_silme();
CREATE TRIGGER t20_calisma_kontrol BEFORE UPDATE OR DELETE ON calisma_saati
    FOR EACH ROW EXECUTE FUNCTION trg_calisma_kontrol();
CREATE TRIGGER t20_durum_sabit BEFORE INSERT OR UPDATE OR DELETE ON randevu_durum
    FOR EACH ROW EXECUTE FUNCTION trg_islem_yasak();
CREATE TRIGGER t20_yontem_sabit BEFORE INSERT OR UPDATE OR DELETE ON odeme_yontemi
    FOR EACH ROW EXECUTE FUNCTION trg_islem_yasak();
CREATE TRIGGER t20_randevu_kontrol BEFORE INSERT OR UPDATE OR DELETE ON randevu
    FOR EACH ROW EXECUTE FUNCTION trg_randevu_kontrol();
CREATE TRIGGER t20_randevu_hizmet_kontrol BEFORE INSERT OR UPDATE OR DELETE ON randevu_hizmet
    FOR EACH ROW EXECUTE FUNCTION trg_randevu_hizmet_kontrol();
CREATE CONSTRAINT TRIGGER t90_randevu_butunlugu AFTER INSERT OR UPDATE ON randevu
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION trg_randevu_butunlugu();
CREATE CONSTRAINT TRIGGER t90_randevu_hizmet_butunlugu AFTER INSERT ON randevu_hizmet
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION trg_randevu_butunlugu();
CREATE TRIGGER t20_odeme_kontrol BEFORE INSERT OR UPDATE OR DELETE ON odeme
    FOR EACH ROW EXECUTE FUNCTION trg_odeme_kontrol();
CREATE TRIGGER t20_urun_baslangic BEFORE INSERT OR UPDATE ON urun
    FOR EACH ROW EXECUTE FUNCTION trg_urun_baslangic();
CREATE TRIGGER t20_stok_hareket_kontrol BEFORE INSERT OR UPDATE OR DELETE ON stok_hareket
    FOR EACH ROW EXECUTE FUNCTION trg_stok_hareket_kontrol();
CREATE TRIGGER t30_stok_guncelle AFTER INSERT ON stok_hareket
    FOR EACH ROW EXECUTE FUNCTION trg_stok_guncelle();
CREATE CONSTRAINT TRIGGER t90_urun_stok_butunlugu AFTER INSERT OR UPDATE ON urun
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION trg_stok_butunlugu();

-- 6. CANLI KURALLARLA EK ORNEK VERILER
-- Tum yeni kayitlar artik trigger ve fonksiyonlardan gecmektedir.
DO $$
DECLARE m1 INTEGER; m2 INTEGER; p1 INTEGER; p2 INTEGER; v_id INTEGER;
BEGIN
    SELECT kisi_id INTO m1 FROM kisi WHERE telefon='05000000001';
    SELECT kisi_id INTO m2 FROM kisi WHERE telefon='05000000002';
    SELECT kisi_id INTO p1 FROM kisi WHERE telefon='05000000011';
    SELECT kisi_id INTO p2 FROM kisi WHERE telefon='05000000012';
    SELECT randevu_id INTO v_id FROM randevu WHERE durum_id=2 AND musteri_id=m1;
    INSERT INTO odeme(randevu_id,yontem_id) VALUES(v_id,1);
    PERFORM randevu_olustur(m2,p1,(CURRENT_DATE+1)+TIME '10:00',ARRAY[1,3]);
    v_id:=randevu_olustur(m1,p2,(CURRENT_DATE+1)+TIME '11:00',ARRAY[4]);
    UPDATE randevu SET durum_id=3 WHERE randevu_id=v_id;
    INSERT INTO stok_hareket(urun_id,personel_id,hareket_turu,miktar) VALUES
        (1,p1,'Giriş',20),(2,p1,'Giriş',10),(3,p2,'Giriş',15);
    INSERT INTO stok_hareket(urun_id,personel_id,hareket_turu,miktar) VALUES(1,p1,'Çıkış',3);
END;
$$;

-- Ertelenmis kontrolleri burada da tetikle; herhangi bir hata tum kurulumu geri alir.
SET CONSTRAINTS ALL IMMEDIATE;

-- 7. BACKEND ICIN TEKNIK DB ROLU (kullanici hesap/yetki modulu degildir).
-- Bu rol NOLOGIN; backend icin ileride ayri LOGIN rolu ve yerel parola tanimlanir.
-- postgres ile backend baglanmayacak. Superuser/nesne sahibi yoneticiye guvenilir.
-- Ozellikle kisi/randevu/detay ekleme kontrollu fonksiyonlar uzerindendir.
-- PUBLIC semasina nesne ekleyebilen guvenilmeyen roller bulunmamalidir.
DO $$
BEGIN
    IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='kuafor_app_db') THEN
        CREATE ROLE kuafor_app_db NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
    ELSIF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='kuafor_app_db'
        AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)) THEN
        RAISE EXCEPTION 'Mevcut kuafor_app_db rolü güvenli NOLOGIN rolüne uygun değil.';
    END IF;
END;
$$;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO kuafor_app_db;
DO $$
BEGIN
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO kuafor_app_db', current_database());
END;
$$;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, kuafor_app_db;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, kuafor_app_db;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO kuafor_app_db;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO kuafor_app_db;

-- Basit CRUD icin dogrudan SELECT/INSERT/UPDATE/DELETE; is kurallari DB'de.
-- Kisi silme, FK CASCADE ile alt kaydi da siler; gecmis referanslar RESTRICT eder.
GRANT UPDATE(ad,soyad,telefon) ON kisi TO kuafor_app_db;
GRANT DELETE ON kisi, musteri_not, personel_rol, hizmet_kategori, hizmet,
    personel_hizmet, calisma_saati, urun_kategori, tedarikci, urun TO kuafor_app_db;
GRANT INSERT(musteri_id,not_icerigi), UPDATE(not_icerigi) ON musteri_not TO kuafor_app_db;
GRANT INSERT(rol_adi), UPDATE(rol_adi) ON personel_rol TO kuafor_app_db;
GRANT UPDATE(rol_id,ise_baslama_tarihi,isten_ayrilma_tarihi) ON personel TO kuafor_app_db;
GRANT INSERT(kategori_adi), UPDATE(kategori_adi) ON hizmet_kategori TO kuafor_app_db;
GRANT INSERT(kategori_id,hizmet_adi,fiyat,sure_dakika,aktif_mi),
    UPDATE(kategori_id,hizmet_adi,fiyat,sure_dakika,aktif_mi) ON hizmet TO kuafor_app_db;
GRANT INSERT(personel_id,hizmet_id) ON personel_hizmet TO kuafor_app_db;
GRANT INSERT(personel_id,haftanin_gunu,baslangic_saati,bitis_saati),
    UPDATE(baslangic_saati,bitis_saati) ON calisma_saati TO kuafor_app_db;
GRANT UPDATE(baslangic_zamani,durum_id) ON randevu TO kuafor_app_db;
GRANT INSERT(randevu_id,yontem_id), UPDATE(yontem_id) ON odeme TO kuafor_app_db;
GRANT INSERT(kategori_adi), UPDATE(kategori_adi) ON urun_kategori TO kuafor_app_db;
GRANT INSERT(tedarikci_adi,telefon), UPDATE(tedarikci_adi,telefon) ON tedarikci TO kuafor_app_db;
GRANT INSERT(kategori_id,tedarikci_id,urun_adi,aktif_mi),
    UPDATE(kategori_id,tedarikci_id,urun_adi,aktif_mi) ON urun TO kuafor_app_db;
GRANT INSERT(urun_id,personel_id,hareket_turu,miktar) ON stok_hareket TO kuafor_app_db;

-- Normal fonksiyonlara yalnizca uygulama rolu ve sahibi erisebilir.
REVOKE ALL ON FUNCTION musteri_ekle(TEXT,TEXT,TEXT),
    personel_ekle(TEXT,TEXT,TEXT,INTEGER,DATE),
    randevu_olustur(INTEGER,INTEGER,TIMESTAMP,INTEGER[]),
    randevu_toplam_tutar(INTEGER), randevu_toplam_sure(INTEGER), odeme_bekleyenler() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION musteri_ekle(TEXT,TEXT,TEXT),
    personel_ekle(TEXT,TEXT,TEXT,INTEGER,DATE),
    randevu_olustur(INTEGER,INTEGER,TIMESTAMP,INTEGER[]),
    randevu_toplam_tutar(INTEGER), randevu_toplam_sure(INTEGER), odeme_bekleyenler() TO kuafor_app_db;
-- Trigger fonksiyonlarina PUBLIC erisimi verilmez.
REVOKE ALL ON FUNCTION trg_yazma_kilidi(),
    trg_sabit_alanlar(),
    trg_islem_yasak(),
    trg_alt_tur(),
    trg_kalitim_butunlugu(),
    trg_not_zamani(),
    trg_personel_ayrilma(),
    trg_uzmanlik_silme(),
    trg_calisma_kontrol(),
    trg_randevu_kontrol(),
    trg_randevu_hizmet_kontrol(),
    trg_randevu_butunlugu(),
    trg_odeme_kontrol(),
    trg_urun_baslangic(),
    trg_stok_hareket_kontrol(),
    trg_stok_guncelle(),
    trg_stok_butunlugu() FROM PUBLIC;

-- 8. Kurulum sonu örnek veri kontrolleri (hata varsa rollback).
-- Nesne sayıları COMMIT sonrasındaki sorguda bilgi amaçlı gösterilir.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM kisi k LEFT JOIN musteri m USING(kisi_id) LEFT JOIN personel p USING(kisi_id)
        WHERE NOT ((k.kisi_turu='M' AND m.kisi_id IS NOT NULL AND p.kisi_id IS NULL)
                OR (k.kisi_turu='P' AND p.kisi_id IS NOT NULL AND m.kisi_id IS NULL))) THEN
        RAISE EXCEPTION 'Örnek kalıtım verisi geçersiz.';
    END IF;
    IF EXISTS (SELECT 1 FROM randevu r WHERE randevu_toplam_sure(r.randevu_id)<=0 OR
        r.bitis_zamani-r.baslangic_zamani<>randevu_toplam_sure(r.randevu_id)*interval '1 minute') THEN
        RAISE EXCEPTION 'Örnek randevu süreleri geçersiz.';
    END IF;
    IF EXISTS (SELECT 1 FROM odeme o JOIN randevu r USING(randevu_id)
        WHERE r.durum_id<>2 OR o.tutar<>randevu_toplam_tutar(r.randevu_id)) THEN
        RAISE EXCEPTION 'Örnek ödeme geçersiz.';
    END IF;
    IF EXISTS (SELECT 1 FROM urun u WHERE u.stok_miktari<>(SELECT COALESCE(sum(
        CASE WHEN sh.hareket_turu='Giriş' THEN sh.miktar::bigint ELSE -sh.miktar::bigint END),0)
        FROM stok_hareket sh WHERE sh.urun_id=u.urun_id)) THEN
        RAISE EXCEPTION 'Örnek stok bakiyesi geçersiz.';
    END IF;
    RAISE NOTICE 'Kurulum ve örnek veri kontrolleri tamamlandı.';
END;
$$;
COMMIT;

-- Kurulum tamamlandiginda Data Output'ta asagidaki sayilar gorunur.
SELECT 'Tablo' AS nesne, count(*) AS adet FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind='r'
UNION ALL SELECT 'Yabanci anahtar',count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace
    WHERE n.nspname='public' AND c.contype='f'
UNION ALL SELECT 'Normal fonksiyon',count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname IN ('musteri_ekle','personel_ekle','randevu_olustur','randevu_toplam_tutar','randevu_toplam_sure','odeme_bekleyenler')
UNION ALL SELECT 'Trigger',count(*) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal;

/* 9. KONTROL SORGULARI (kurulumda calismaz; ayrica secip calistirin)
-- Goruntuleme / arama ornekleri (backend dogrudan sorgu kullanabilir):
SELECT k.kisi_id,k.ad,k.soyad,k.telefon,m.kayit_tarihi
FROM musteri m JOIN kisi k USING(kisi_id) WHERE k.ad ILIKE '%ay%';
SELECT r.randevu_id,d.durum_adi,r.baslangic_zamani,r.bitis_zamani,
       randevu_toplam_tutar(r.randevu_id) AS toplam_tutar,
       randevu_toplam_sure(r.randevu_id) AS toplam_sure,
       CASE WHEN r.durum_id=2 AND o.odeme_id IS NULL THEN 'Ödeme Bekliyor'
            WHEN o.odeme_id IS NOT NULL THEN 'Ödendi' ELSE '-' END AS odeme_durumu
FROM randevu r JOIN randevu_durum d USING(durum_id) LEFT JOIN odeme o USING(randevu_id);
SELECT urun_id,urun_adi,stok_miktari,aktif_mi FROM urun ORDER BY urun_id;
SELECT * FROM odeme_bekleyenler();

-- CRUD basarili ornek: asil ornek veriler korunur.
BEGIN;
SET LOCAL ROLE kuafor_app_db;
INSERT INTO hizmet_kategori(kategori_adi) VALUES('Gecici Test');
SELECT * FROM hizmet_kategori WHERE kategori_adi ILIKE '%test%';
UPDATE hizmet_kategori SET kategori_adi='Gecici Test 2' WHERE kategori_adi='Gecici Test';
DELETE FROM hizmet_kategori WHERE kategori_adi='Gecici Test 2';
ROLLBACK;

-- Negatif testleri TEK TEK, BEGIN; ile baslatilan yeni transaction icinde calistirin.
-- Ertelenmis kurallar icin SET CONSTRAINTS ALL IMMEDIATE; kullanin.
-- Her test sonunda (hata olmasa bile) ROLLBACK; calistirin.
-- 1. Tek odeme: UNIQUE ihlali.
INSERT INTO odeme(randevu_id,yontem_id) SELECT randevu_id,2 FROM odeme LIMIT 1;
-- 2. Aktif randevuya odeme.
INSERT INTO odeme(randevu_id,yontem_id) SELECT randevu_id,1 FROM randevu WHERE durum_id=1 LIMIT 1;
-- 3. Stok yetersizligi.
INSERT INTO stok_hareket(urun_id,personel_id,hareket_turu,miktar)
    SELECT u.urun_id,p.kisi_id,'Çıkış',u.stok_miktari+1 FROM urun u CROSS JOIN personel p LIMIT 1;
-- 4. Randevu silme.
DELETE FROM randevu WHERE randevu_id=(SELECT min(randevu_id) FROM randevu);
-- 5. Stok dogrudan degistirme (transaction sonu kontrolu).
UPDATE urun SET stok_miktari=stok_miktari+1 WHERE urun_id=1;
-- 6. Aktif randevu cakismasi.
SELECT randevu_olustur(musteri_id,personel_id,baslangic_zamani,ARRAY[1])
FROM randevu WHERE durum_id=1 LIMIT 1;
-- 7. Kalitimsiz kisi (transaction sonu kontrolu).
INSERT INTO kisi(ad,soyad,telefon,kisi_turu) VALUES('Test','Test','000','M');
-- 8. Sabit odeme yontemi degistirme.
UPDATE odeme_yontemi SET yontem_adi='Test' WHERE yontem_id=1;
-- 9. App yetki kontrolu (sahip/superuser ile test):
BEGIN;
SET LOCAL ROLE kuafor_app_db;
UPDATE urun SET stok_miktari=500 WHERE urun_id=1; -- izin hatasi beklenir
ROLLBACK;

-- 10. Tedarikci telefonu NULL olamaz.
INSERT INTO tedarikci(tedarikci_adi,telefon) VALUES('Test Tedarikci NULL',NULL);
-- 11. Tedarikci telefonu bos veya yalnizca bosluk olamaz.
INSERT INTO tedarikci(tedarikci_adi,telefon) VALUES('Test Tedarikci Bos','   ');

-- 12. Gelecekte ayrilma reddedilir (ornek p2, aktif randevusu yok).
UPDATE personel SET isten_ayrilma_tarihi=timezone('Europe/Istanbul',clock_timestamp())::date+1
WHERE kisi_id=(SELECT kisi_id FROM kisi WHERE telefon='05000000012');
-- 13. Aktif randevulu personel ayrilamaz (ornek p1).
UPDATE personel SET isten_ayrilma_tarihi=timezone('Europe/Istanbul',clock_timestamp())::date
WHERE kisi_id=(SELECT kisi_id FROM kisi WHERE telefon='05000000011');
-- 14. Ayrilma, tarih duzeltme ve geri alma kabul edilir (ornek p2).
BEGIN;
UPDATE personel SET isten_ayrilma_tarihi=timezone('Europe/Istanbul',clock_timestamp())::date
WHERE kisi_id=(SELECT kisi_id FROM kisi WHERE telefon='05000000012');
UPDATE personel SET isten_ayrilma_tarihi=isten_ayrilma_tarihi-1
WHERE kisi_id=(SELECT kisi_id FROM kisi WHERE telefon='05000000012');
UPDATE personel SET isten_ayrilma_tarihi=NULL
WHERE kisi_id=(SELECT kisi_id FROM kisi WHERE telefon='05000000012');
ROLLBACK;

-- 15. İşe başlama tarihini geriye çekmek (geçerli düzeltme, uygulama rolüyle).
BEGIN;
SET LOCAL ROLE kuafor_app_db;
UPDATE personel SET ise_baslama_tarihi=ise_baslama_tarihi-1
WHERE kisi_id=(SELECT kisi_id FROM kisi WHERE telefon='05000000011');
ROLLBACK;

-- 16. Mevcut randevudan sonraki işe başlama tarihi reddedilir.
UPDATE personel SET ise_baslama_tarihi=(SELECT min(baslangic_zamani::date)+1
    FROM randevu WHERE personel_id=personel.kisi_id)
WHERE kisi_id=(SELECT kisi_id FROM kisi WHERE telefon='05000000011');

-- 17. Stok varken ürünü pasife alma Türkçe iş kuralı hatası verir.
UPDATE urun SET aktif_mi=FALSE WHERE urun_id=1;

-- 18. Stok kaydı olan, randevusu olmayan personelin başlangıç tarihi ileri alınamaz.
-- Bu testi ayrı bir transaction içinde çalıştırın; hata sonrası ROLLBACK.
BEGIN;
DO $$
DECLARE v_id INTEGER;
BEGIN
    v_id:=personel_ekle('Test','Stok','00000000999',1,
        timezone('Europe/Istanbul',clock_timestamp())::date-1);
    INSERT INTO stok_hareket(urun_id,personel_id,hareket_turu,miktar)
        VALUES(1,v_id,'Giriş',1);
    UPDATE personel SET ise_baslama_tarihi=timezone('Europe/Istanbul',clock_timestamp())::date+1
    WHERE kisi_id=v_id;
END;
$$;
ROLLBACK;

-- Backend kullanicisi: daha sonra postgres olarak LOGIN rolu olusturup
-- GRANT kuafor_app_db TO <backend_rolu>; ile uyelik verilecek.
-- Parola kaynak koduna yazilmayacak; backend .env kullanacak.
-- Fonksiyon cagri ornekleri: SELECT musteri_ekle(...), SELECT personel_ekle(...),
-- SELECT randevu_olustur(...), SELECT randevu_toplam_tutar(...), SELECT randevu_toplam_sure(...), SELECT * FROM odeme_bekleyenler().
-- UI onay pencereleri ve CRUD ekran goruntuleri uygulama asamasinda hazirlanacaktir.
*/
