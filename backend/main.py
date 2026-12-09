"""Kadın Kuaförü Yönetim Sistemi API uygulaması."""

import logging
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path as FilePath
from typing import Annotated, Literal, Optional, Union

import psycopg
from fastapi import FastAPI, HTTPException, Path, Query, Request, Response
from fastapi.exception_handlers import http_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from psycopg import errors, sql
from psycopg.rows import dict_row
from pydantic import (
    BaseModel, ConfigDict, Field, NaiveDatetime, StrictBool, StrictInt, StringConstraints,
    field_validator,
)
from pydantic_core import PydanticCustomError
from starlette.exceptions import HTTPException as StarletteHTTPException

from .database import DatabaseConfigurationError, transaction

logger = logging.getLogger(__name__)


class APIHatasi(BaseModel):
    detail: str


class AlanDogrulamaHatasi(BaseModel):
    loc: list[Union[str, int]]
    msg: str
    type: str


class GirdiHatasi(BaseModel):
    detail: Union[str, list[AlanDogrulamaHatasi]]


HATA_YANITLARI = {
    404: {"model": APIHatasi, "description": "Kayıt veya bağlı kayıt bulunamadı."},
    409: {"model": APIHatasi, "description": "Çakışma veya iş kuralı ihlali."},
    422: {"model": GirdiHatasi, "description": "Geçersiz istek alanı veya girdi değeri."},
    500: {"model": APIHatasi, "description": "Veritabanı işlemi tamamlanamadı."},
    503: {"model": APIHatasi, "description": "Veritabanı bağlantısı kullanılamıyor."},
}
YONLENDIRME_MESAJLARI = {
    404: ("Not Found", "İstenen adres bulunamadı."),
    405: ("Method Not Allowed", "Bu uç nokta için HTTP yöntemi desteklenmiyor."),
}


def hata_yanitlari(*durum_kodlari: int):
    return {kod: HATA_YANITLARI[kod] for kod in durum_kodlari}


app = FastAPI(
    title="Kadın Kuaförü Yönetim Sistemi",
    description=(
        "Tanımsız yol HTTP 404, desteklenmeyen yöntem HTTP 405 döndürür. "
        "İkisinde de `detail` Türkçe hata metnidir. "
        "405 yanıtındaki `Allow` başlığı yönlendiricinin bildirdiği yöntemi gösterir."
    ),
    responses=hata_yanitlari(500, 503),
)

FRONTEND_DIR = FilePath(__file__).resolve().parent.parent / "frontend"
app.mount("/frontend", StaticFiles(directory=FRONTEND_DIR), name="frontend")


@app.get("/", include_in_schema=False, response_class=FileResponse)
def panel():
    return FileResponse(FRONTEND_DIR / "index.html")


def metin_arama_kosulu(sutun_ifadesi: str) -> str:
    """Sabit bir SQL sütun ifadesi için arama koşulu oluşturur."""
    harfler = "'IİıÇĞÖŞÜ', 'iiiçğöşü'"
    return f"strpos(lower(translate({sutun_ifadesi}, {harfler})), lower(translate(%s, {harfler}))) > 0"


ZorunluMetin = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
YerelSaat = Annotated[
    str, StringConstraints(pattern=r"^(?:[01][0-9]|2[0-4]):[0-5][0-9](?::[0-5][0-9](?:[.][0-9]{1,6})?)?$")
]
MUSTERI_YOK = "Müşteri bulunamadı."
NOT_YOK = "Bu müşteriye ait not bulunamadı."
BAGLANTI_YOK = "Veritabanı bağlantısı kullanılamıyor."
PERSONEL_YOK = "Personel bulunamadı."
ROL_YOK = "Personel rolü bulunamadı."
HIZMET_YOK = "Hizmet bulunamadı."
HIZMET_KATEGORISI_YOK = "Hizmet kategorisi bulunamadı."
RANDEVU_YOK = "Randevu bulunamadı."
ODEME_YOK = "Ödeme bulunamadı."
ODEME_YONTEMI_YOK = "Ödeme yöntemi bulunamadı."
URUN_YOK = "Ürün bulunamadı."
URUN_KATEGORISI_YOK = "Ürün kategorisi bulunamadı."
TEDARIKCI_YOK = "Tedarikçi bulunamadı."
STOK_HAREKETI_YOK = "Stok hareketi bulunamadı."
STOK_PERSONEL_HATASI = "Stok hareketini çalışan bir personel yapmalıdır."
AKTIF_UZMANLIK_HATASI = "Uzmanlık aktif randevuda kullanılıyor."

MUSTERI_SELECT = """
    SELECT k.kisi_id, k.ad, k.soyad, k.telefon, m.kayit_tarihi
    FROM public.kisi AS k
    JOIN public.musteri AS m ON m.kisi_id = k.kisi_id
"""

CalismaDurumu = Literal["calisiyor", "ayrildi", "baslamadi"]
PERSONEL_SELECT = """
    SELECT k.kisi_id, k.ad, k.soyad, k.telefon, p.rol_id, r.rol_adi,
           p.ise_baslama_tarihi, p.isten_ayrilma_tarihi,
           CASE
               WHEN p.isten_ayrilma_tarihi IS NOT NULL THEN 'ayrildi'
               WHEN p.ise_baslama_tarihi > CURRENT_DATE THEN 'baslamadi'
               ELSE 'calisiyor'
           END AS calisma_durumu
    FROM public.kisi AS k
    JOIN public.personel AS p ON p.kisi_id = k.kisi_id
    JOIN public.personel_rol AS r ON r.rol_id = p.rol_id
"""

HIZMET_SELECT = """
    SELECT h.hizmet_id, h.kategori_id, k.kategori_adi, h.hizmet_adi,
           h.fiyat, h.sure_dakika, h.aktif_mi
    FROM public.hizmet AS h
    JOIN public.hizmet_kategori AS k ON k.kategori_id = h.kategori_id
"""

RANDEVU_SELECT = """
    SELECT r.randevu_id,
           jsonb_build_object(
               'kisi_id', mk.kisi_id, 'ad', mk.ad, 'soyad', mk.soyad, 'telefon', mk.telefon
           ) AS musteri,
           jsonb_build_object(
               'kisi_id', pk.kisi_id, 'ad', pk.ad, 'soyad', pk.soyad, 'telefon', pk.telefon
           ) AS personel,
           r.baslangic_zamani, r.bitis_zamani, r.gercek_bitis_zamani,
           d.durum_id, d.durum_adi,
           public.randevu_toplam_tutar(r.randevu_id) AS toplam_tutar,
           public.randevu_toplam_sure(r.randevu_id) AS toplam_sure,
           CASE
               WHEN o.randevu_id IS NOT NULL THEN 'odendi'
               WHEN d.durum_id = 2 THEN 'odeme_bekliyor'
               ELSE 'uygulanamaz'
           END AS odeme_durumu,
           COALESCE((
               SELECT jsonb_agg(jsonb_build_object(
                   'hizmet_id', rh.hizmet_id, 'hizmet_adi', h.hizmet_adi,
                   'uygulanan_fiyat', rh.uygulanan_fiyat::text,
                   'planlanan_sure_dakika', rh.planlanan_sure_dakika
               ) ORDER BY rh.hizmet_id)
               FROM public.randevu_hizmet AS rh
               JOIN public.hizmet AS h ON h.hizmet_id = rh.hizmet_id
               WHERE rh.randevu_id = r.randevu_id
           ), '[]'::jsonb) AS hizmetler
    FROM public.randevu AS r
    JOIN public.musteri AS m ON m.kisi_id = r.musteri_id
    JOIN public.kisi AS mk ON mk.kisi_id = m.kisi_id
    JOIN public.personel AS p ON p.kisi_id = r.personel_id
    JOIN public.kisi AS pk ON pk.kisi_id = p.kisi_id
    JOIN public.randevu_durum AS d ON d.durum_id = r.durum_id
    LEFT JOIN public.odeme AS o ON o.randevu_id = r.randevu_id
"""

DASHBOARD_SELECT = f"""
    WITH bugun AS (
        SELECT timezone('Europe/Istanbul', CURRENT_TIMESTAMP)::date AS tarih
    ),
    gunluk_randevular AS (
        {RANDEVU_SELECT}
        CROSS JOIN bugun AS b
        WHERE r.baslangic_zamani >= b.tarih
          AND r.baslangic_zamani < b.tarih + 1
    ),
    randevu_ozeti AS (
        SELECT count(*) AS toplam,
               count(*) FILTER (WHERE g.durum_id = 1) AS aktif,
               count(*) FILTER (WHERE g.durum_id = 2) AS tamamlanmis,
               count(*) FILTER (WHERE g.durum_id = 3) AS iptal,
               COALESCE(
                   jsonb_agg(
                       to_jsonb(g) || jsonb_build_object('toplam_tutar', g.toplam_tutar::text)
                       ORDER BY g.baslangic_zamani, g.randevu_id
                   ),
                   '[]'::jsonb
               ) AS randevular
        FROM gunluk_randevular AS g
    ),
    odeme_ozeti AS (
        SELECT count(*) AS bekleyen_sayi, COALESCE(sum(toplam_tutar), 0.00)::text AS bekleyen_tutar
        FROM public.odeme_bekleyenler()
    ),
    aktif_urunler AS (
        SELECT urun_id, urun_adi, stok_miktari
        FROM public.urun WHERE aktif_mi
    ),
    urun_ozeti AS (
        SELECT count(*) AS aktif_sayi,
               count(*) FILTER (WHERE u.stok_miktari = 0) AS sifir_stoklu_sayi,
               COALESCE(
                   jsonb_agg(to_jsonb(u) ORDER BY u.urun_adi, u.urun_id), '[]'::jsonb
               ) AS urunler,
               COALESCE(
                   jsonb_agg(to_jsonb(u) ORDER BY u.urun_adi, u.urun_id)
                       FILTER (WHERE u.stok_miktari = 0),
                   '[]'::jsonb
               ) AS sifir_stoklu_urunler
        FROM aktif_urunler AS u
    )
    SELECT b.tarih,
           jsonb_build_object(
               'toplam_musteri_sayisi', (SELECT count(*) FROM public.musteri),
               'calisan_personel_sayisi', (
                   SELECT count(*) FROM public.personel AS p
                   WHERE p.ise_baslama_tarihi <= b.tarih AND p.isten_ayrilma_tarihi IS NULL
               ),
               'bugunku_toplam_randevu_sayisi', r.toplam,
               'bugunku_aktif_randevu_sayisi', r.aktif,
               'bugunku_tamamlanmis_randevu_sayisi', r.tamamlanmis,
               'bugunku_iptal_edilmis_randevu_sayisi', r.iptal,
               'odeme_bekleyen_randevu_sayisi', o.bekleyen_sayi,
               'toplam_bekleyen_odeme_tutari', o.bekleyen_tutar,
               'aktif_hizmet_sayisi', (SELECT count(*) FROM public.hizmet WHERE aktif_mi),
               'aktif_urun_sayisi', u.aktif_sayi,
               'sifir_stoklu_aktif_urun_sayisi', u.sifir_stoklu_sayi
           ) AS istatistikler,
           r.randevular AS bugunku_randevular,
           jsonb_build_object(
               'aktif_urunler', u.urunler, 'sifir_stoklu_urunler', u.sifir_stoklu_urunler
           ) AS stok_ozeti
    FROM bugun AS b
    CROSS JOIN randevu_ozeti AS r
    CROSS JOIN odeme_ozeti AS o
    CROSS JOIN urun_ozeti AS u
"""

ODEME_SELECT = """
    SELECT o.odeme_id, o.randevu_id, o.yontem_id, y.yontem_adi, o.tutar, o.odeme_zamani,
           r.baslangic_zamani,
           jsonb_build_object(
               'kisi_id', mk.kisi_id, 'ad', mk.ad, 'soyad', mk.soyad, 'telefon', mk.telefon
           ) AS musteri,
           jsonb_build_object(
               'kisi_id', pk.kisi_id, 'ad', pk.ad, 'soyad', pk.soyad, 'telefon', pk.telefon
           ) AS personel
    FROM public.odeme AS o
    JOIN public.odeme_yontemi AS y ON y.yontem_id = o.yontem_id
    JOIN public.randevu AS r ON r.randevu_id = o.randevu_id
    JOIN public.kisi AS mk ON mk.kisi_id = r.musteri_id
    JOIN public.kisi AS pk ON pk.kisi_id = r.personel_id
"""

URUN_SELECT = """
    SELECT u.urun_id, u.urun_adi, u.kategori_id, k.kategori_adi,
           u.tedarikci_id, t.tedarikci_adi, u.stok_miktari, u.aktif_mi
    FROM public.urun AS u
    JOIN public.urun_kategori AS k ON k.kategori_id = u.kategori_id
    JOIN public.tedarikci AS t ON t.tedarikci_id = u.tedarikci_id
"""

STOK_HAREKETI_SELECT = """
    SELECT s.hareket_id, s.urun_id, u.urun_adi, s.personel_id,
           k.ad AS personel_ad, k.soyad AS personel_soyad,
           s.hareket_turu, s.miktar, s.hareket_zamani, u.stok_miktari
    FROM public.stok_hareket AS s
    JOIN public.urun AS u ON u.urun_id = s.urun_id
    JOIN public.personel AS p ON p.kisi_id = s.personel_id
    JOIN public.kisi AS k ON k.kisi_id = p.kisi_id
"""

IS_KURALI_TRIGGER_HATALARI = {
    "İşten ayrılma tarihi gelecekte olamaz.": 422,
    "İşe başlama tarihi mevcut randevu kayıtlarından sonra olamaz.": 409,
    "İşe başlama tarihi mevcut stok hareketlerinden sonra olamaz.": 409,
    "Aktif randevular sonuçlandırılmadan personel işten ayrılamaz.": 409,
    AKTIF_UZMANLIK_HATASI: 409,
    "Bu gün aktif randevu bulunduğundan çalışma saati silinemez.": 409,
    "Yeni çalışma saatleri aktif randevuya uygun değil.": 409,
    "En az bir hizmet seçilmelidir.": 422,
    "Hizmet listesinde tekrar veya NULL olamaz.": 422,
    "Seçilen hizmetlerden biri mevcut değil veya pasif.": 422,
    "Hizmet pasif veya mevcut değil.": 422,
    "Geçerli başlangıç zamanı gereklidir.": 422,
    "Randevu geçmişte veya geçersiz bir zamanda olamaz.": 422,
    "Randevu aynı gün içinde bitmelidir.": 422,
    "Randevu aynı gün içinde, pozitif süreyle bitmelidir.": 422,
    "Personel çalışmıyor veya işe başlama tarihi randevuya uygun değil.": 409,
    "Randevu personelin çalışma saatleri dışında.": 409,
    "Personelin seçilen hizmet için uzmanlığı yok.": 409,
    "Aktif randevuda uzmanlık eksik.": 409,
    "Tamamlanmış veya iptal edilmiş randevu değiştirilemez.": 409,
    "Geçersiz randevu durum geçişi.": 409,
    "Randevu başlamadan tamamlanamaz.": 409,
    "Toplam tutar ödeme veri tipi sınırını aşıyor.": 422,
    "Yalnızca tamamlanmış randevuya ödeme eklenebilir.": 409,
    "Ödemenin yalnızca yöntemi değiştirilebilir.": 409,
    "Ödeme tutarı pozitif olmalıdır.": 422,
    "Stok miktarı sıfır olmayan ürün pasife alınamaz.": 409,
    STOK_PERSONEL_HATASI: 409,
    "Pasif veya mevcut olmayan ürüne stok hareketi eklenemez.": 409,
    "Yetersiz stok, pasif ürün veya stok sayısı sınırı.": 409,
    "Stok doğrudan değiştirilemez; stok hareketi oluşturun.": 409,
}
YABANCI_ANAHTAR_HATALARI = {
    "randevu_musteri_id_fkey": (404, MUSTERI_YOK),
    "musteri_not_musteri_id_fkey": (404, MUSTERI_YOK),
    "personel_rol_id_fkey": (404, ROL_YOK),
    "randevu_personel_id_fkey": (404, PERSONEL_YOK),
    "stok_hareket_personel_id_fkey": (409, "Stok hareketi bulunan personel silinemez."),
    "personel_hizmet_personel_id_fkey": (404, PERSONEL_YOK),
    "calisma_saati_personel_id_fkey": (404, PERSONEL_YOK),
    "personel_hizmet_hizmet_id_fkey": (404, HIZMET_YOK),
    "hizmet_kategori_id_fkey": (404, HIZMET_KATEGORISI_YOK),
    "randevu_hizmet_hizmet_id_fkey": (409, "Randevu kaydında kullanılan hizmet silinemez."),
    "odeme_randevu_id_fkey": (404, RANDEVU_YOK),
    "odeme_yontem_id_fkey": (404, ODEME_YONTEMI_YOK),
    "urun_kategori_id_fkey": (404, URUN_KATEGORISI_YOK),
    "urun_tedarikci_id_fkey": (404, TEDARIKCI_YOK),
    "stok_hareket_urun_id_fkey": (409, "Stok hareketi geçmişi bulunan ürün silinemez."),
}
SILME_KISITI_HATALARI = {
    "randevu_musteri_id_fkey": "Randevu kaydı bulunan müşteri silinemez.",
    "randevu_personel_id_fkey": "Randevu kaydı bulunan personel silinemez.",
    "personel_rol_id_fkey": "Personelin kullandığı rol silinemez.",
    "hizmet_kategori_id_fkey": "İçinde hizmet bulunan kategori silinemez.",
    "urun_kategori_id_fkey": "Bağlı ürünü bulunan kategori silinemez.",
    "urun_tedarikci_id_fkey": "Bağlı ürünü bulunan tedarikçi silinemez.",
}


class MusteriGirdisi(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ad: ZorunluMetin
    soyad: ZorunluMetin
    telefon: ZorunluMetin


class MusteriBilgisi(BaseModel):
    kisi_id: int
    ad: str
    soyad: str
    telefon: str
    kayit_tarihi: date


class NotGirdisi(BaseModel):
    model_config = ConfigDict(extra="forbid")

    not_icerigi: ZorunluMetin


class MusteriNotu(BaseModel):
    not_id: int
    musteri_id: int
    not_icerigi: str
    not_zamani: datetime


class PersonelGirdisi(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ad: ZorunluMetin
    soyad: ZorunluMetin
    telefon: ZorunluMetin
    rol_id: int
    ise_baslama_tarihi: date
    isten_ayrilma_tarihi: Optional[date] = None


class PersonelBilgisi(BaseModel):
    kisi_id: int
    ad: str
    soyad: str
    telefon: str
    rol_id: int
    rol_adi: str
    ise_baslama_tarihi: date
    isten_ayrilma_tarihi: Optional[date]
    calisma_durumu: CalismaDurumu


class RolGirdisi(BaseModel):
    model_config = ConfigDict(extra="forbid")

    rol_adi: ZorunluMetin


class PersonelRolu(BaseModel):
    rol_id: int
    rol_adi: str


class UzmanlikGirdisi(BaseModel):
    model_config = ConfigDict(extra="forbid")

    hizmet_id: int


class UzmanlikHizmeti(BaseModel):
    hizmet_id: int
    hizmet_adi: str
    aktif_mi: bool


class SaatAraligiGirdisi(BaseModel):
    model_config = ConfigDict(extra="forbid")

    baslangic_saati: YerelSaat
    bitis_saati: YerelSaat


class CalismaSaatiGirdisi(SaatAraligiGirdisi):
    haftanin_gunu: Annotated[int, Field(ge=1, le=7)]


class CalismaSaati(BaseModel):
    personel_id: int
    haftanin_gunu: int
    baslangic_saati: str
    bitis_saati: str


class HizmetKategoriGirdisi(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kategori_adi: ZorunluMetin


class HizmetKategoriBilgisi(BaseModel):
    kategori_id: int
    kategori_adi: str


class HizmetGirdisi(BaseModel):
    model_config = ConfigDict(extra="forbid")

    hizmet_adi: ZorunluMetin
    kategori_id: StrictInt
    fiyat: Decimal
    sure_dakika: StrictInt
    aktif_mi: Optional[StrictBool] = None


class HizmetBilgisi(BaseModel):
    hizmet_id: int
    kategori_id: int
    kategori_adi: str
    hizmet_adi: str
    fiyat: Decimal
    sure_dakika: int
    aktif_mi: bool


class RandevuZamanGirdisi(BaseModel):
    model_config = ConfigDict(extra="forbid")

    baslangic_zamani: NaiveDatetime

    @field_validator("baslangic_zamani", mode="before")
    @classmethod
    def tarih_ve_saat_gerekli(cls, deger):
        if isinstance(deger, datetime):
            return deger
        if isinstance(deger, str) and len(deger) > 10 and deger[10] in ("T", "t", " "):
            return deger
        raise PydanticCustomError("randevu_zaman_bicimi", "Başlangıç tarihi ve saati zorunludur.")


class RandevuGirdisi(RandevuZamanGirdisi):
    musteri_id: StrictInt
    personel_id: StrictInt
    hizmet_idleri: list[StrictInt]


class RandevuKisiBilgisi(BaseModel):
    kisi_id: int
    ad: str
    soyad: str
    telefon: str


class RandevuHizmetBilgisi(BaseModel):
    hizmet_id: int
    hizmet_adi: str
    uygulanan_fiyat: Decimal
    planlanan_sure_dakika: int


class RandevuDurumu(BaseModel):
    durum_id: int
    durum_adi: str


class RandevuBilgisi(RandevuDurumu):
    randevu_id: int
    musteri: RandevuKisiBilgisi
    personel: RandevuKisiBilgisi
    hizmetler: list[RandevuHizmetBilgisi]
    baslangic_zamani: datetime
    bitis_zamani: datetime
    gercek_bitis_zamani: Optional[datetime]
    toplam_sure: int
    toplam_tutar: Decimal
    odeme_durumu: Literal["odendi", "odeme_bekliyor", "uygulanamaz"]


class OdemeYontemiGirdisi(BaseModel):
    model_config = ConfigDict(extra="forbid")

    yontem_id: StrictInt


class OdemeGirdisi(OdemeYontemiGirdisi):
    randevu_id: StrictInt


class OdemeYontemiBilgisi(BaseModel):
    yontem_id: int
    yontem_adi: str


class OdemeBilgisi(OdemeYontemiBilgisi):
    odeme_id: int
    randevu_id: int
    musteri: RandevuKisiBilgisi
    personel: RandevuKisiBilgisi
    baslangic_zamani: datetime
    tutar: Decimal
    odeme_zamani: datetime


class OdemeBekleyenRandevu(BaseModel):
    randevu_id: int
    musteri_id: int
    ad: str
    soyad: str
    baslangic_zamani: datetime
    toplam_tutar: Decimal


class UrunKategoriGirdisi(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kategori_adi: ZorunluMetin


class UrunKategoriBilgisi(BaseModel):
    kategori_id: int
    kategori_adi: str


class TedarikciGirdisi(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tedarikci_adi: ZorunluMetin
    telefon: ZorunluMetin


class TedarikciBilgisi(BaseModel):
    tedarikci_id: int
    tedarikci_adi: str
    telefon: str


class UrunGirdisi(BaseModel):
    model_config = ConfigDict(extra="forbid")

    urun_adi: ZorunluMetin
    kategori_id: StrictInt
    tedarikci_id: StrictInt
    aktif_mi: Optional[StrictBool] = None


class UrunBilgisi(BaseModel):
    urun_id: int
    urun_adi: str
    kategori_id: int
    kategori_adi: str
    tedarikci_id: int
    tedarikci_adi: str
    stok_miktari: int
    aktif_mi: bool


StokHareketTuru = Literal["Giriş", "Çıkış"]


class StokHareketiGirdisi(BaseModel):
    model_config = ConfigDict(extra="forbid")

    urun_id: StrictInt
    personel_id: StrictInt
    hareket_turu: StokHareketTuru
    miktar: StrictInt


class StokHareketiBilgisi(BaseModel):
    hareket_id: int
    urun_id: int
    urun_adi: str
    personel_id: int
    personel_ad: str
    personel_soyad: str
    hareket_turu: StokHareketTuru
    miktar: int
    hareket_zamani: datetime


class StokHareketiSonucu(StokHareketiBilgisi):
    stok_miktari: int


class DashboardIstatistikleri(BaseModel):
    toplam_musteri_sayisi: int
    calisan_personel_sayisi: int
    bugunku_toplam_randevu_sayisi: int
    bugunku_aktif_randevu_sayisi: int
    bugunku_tamamlanmis_randevu_sayisi: int
    bugunku_iptal_edilmis_randevu_sayisi: int
    odeme_bekleyen_randevu_sayisi: int
    toplam_bekleyen_odeme_tutari: Decimal
    aktif_hizmet_sayisi: int
    aktif_urun_sayisi: int
    sifir_stoklu_aktif_urun_sayisi: int


class DashboardKisiAdi(BaseModel):
    ad: str
    soyad: str


class DashboardRandevusu(RandevuDurumu):
    randevu_id: int
    musteri: DashboardKisiAdi
    personel: DashboardKisiAdi
    hizmetler: list[RandevuHizmetBilgisi]
    baslangic_zamani: datetime
    bitis_zamani: datetime
    toplam_sure: int
    toplam_tutar: Decimal
    odeme_durumu: Literal["odendi", "odeme_bekliyor", "uygulanamaz"]


class DashboardStokUrunu(BaseModel):
    urun_id: int
    urun_adi: str
    stok_miktari: int


class DashboardStokOzeti(BaseModel):
    aktif_urunler: list[DashboardStokUrunu]
    sifir_stoklu_urunler: list[DashboardStokUrunu]


class DashboardBilgisi(BaseModel):
    tarih: date
    istatistikler: DashboardIstatistikleri
    bugunku_randevular: list[DashboardRandevusu]
    stok_ozeti: DashboardStokOzeti


@app.exception_handler(RequestValidationError)
async def istek_hatasi(_request: Request, error: RequestValidationError):
    messages = {
        "missing": "Bu alan zorunludur.",
        "string_too_short": "Bu alan boş bırakılamaz.",
        "string_type": "Bu alan metin olmalıdır.",
        "extra_forbidden": "Bu alan istekte kullanılamaz.",
        "int_parsing": "Bu değer tam sayı olmalıdır.",
        "int_type": "Bu değer tam sayı olmalıdır.",
        "decimal_parsing": "Geçerli bir sayı girin.",
        "decimal_type": "Geçerli bir sayı girin.",
        "finite_number": "Geçerli ve sonlu bir sayı girin.",
        "timezone_naive": "Başlangıç zamanını saat dilimi eklemeden İstanbul saatiyle girin.",
        "randevu_zaman_bicimi": "Başlangıç tarihi ve saati zorunludur.",
        "datetime_from_date_parsing": "Başlangıç zamanını geçerli bir tarih ve saat olarak girin.",
        "date_from_datetime_parsing": "Geçerli bir tarih girin.",
        "bool_parsing": "Bu değer true veya false olmalıdır.",
        "bool_type": "Bu değer true veya false olmalıdır.",
        "json_invalid": "İstek gövdesi geçerli JSON olmalıdır.",
        "greater_than_equal": "Haftanın günü 1 ile 7 arasında olmalıdır.",
        "less_than_equal": "Haftanın günü 1 ile 7 arasında olmalıdır.",
        "string_pattern_mismatch": "Saati 09:00 veya 09:00:00 biçiminde girin.",
    }
    alan_mesajlari = {
        ("hareket_turu", "literal_error"): "Hareket türü Giriş veya Çıkış olmalıdır.",
        ("miktar", "int_type"): "Miktar pozitif bir tam sayı olmalıdır.",
    }
    detail = [
        {
            "loc": issue["loc"],
            "msg": alan_mesajlari.get(
                (issue["loc"][-1] if issue["loc"] else None, issue["type"]),
                messages.get(issue["type"], "Geçersiz değer."),
            ),
            "type": issue["type"],
        }
        for issue in error.errors()
    ]
    return JSONResponse(status_code=422, content={"detail": detail})


@app.exception_handler(DatabaseConfigurationError)
async def baglanti_ayari_hatasi(_request: Request, _error: DatabaseConfigurationError):
    return JSONResponse(status_code=503, content={"detail": BAGLANTI_YOK})


@app.exception_handler(StarletteHTTPException)
async def http_hatasi(request: Request, error: StarletteHTTPException):
    mesajlar = YONLENDIRME_MESAJLARI.get(error.status_code)
    if mesajlar is not None and error.detail == mesajlar[0]:
        return JSONResponse(
            status_code=error.status_code, content={"detail": mesajlar[1]}, headers=error.headers
        )
    return await http_exception_handler(request, error)


@app.exception_handler(psycopg.Error)
async def veritabani_hatasi(request: Request, error: psycopg.Error):
    if isinstance(error, (errors.ForeignKeyViolation, errors.RestrictViolation)):
        constraint = error.diag.constraint_name
        silme_mesaji = SILME_KISITI_HATALARI.get(constraint)
        if isinstance(error, errors.RestrictViolation) and silme_mesaji:
            code, message = 409, silme_mesaji
        else:
            code, message = YABANCI_ANAHTAR_HATALARI.get(
                constraint, (409, "İlişkili kayıtlar nedeniyle işlem tamamlanamadı.")
            )
    elif isinstance(error, errors.ExclusionViolation):
        code = 409
        message = {
            "randevu_personel_cakisma": "Personelin bu saatlerde başka bir aktif randevusu var.",
            "randevu_musteri_cakisma": "Müşterinin bu saatlerde başka bir aktif randevusu var.",
        }.get(error.diag.constraint_name, "Çakışan kayıt nedeniyle işlem tamamlanamadı.")
    elif isinstance(error, errors.UniqueViolation):
        code = 409
        message = {
            "personel_rol_rol_adi_key": "Bu rol adı zaten kullanılıyor.",
            "personel_hizmet_pkey": "Bu uzmanlık personele zaten eklenmiş.",
            "calisma_saati_pkey": "Personelin bu gün için çalışma saati zaten var.",
            "hizmet_kategori_kategori_adi_key": "Bu kategori adı zaten kullanılıyor.",
            "hizmet_hizmet_adi_key": "Bu hizmet adı zaten kullanılıyor.",
            "odeme_randevu_id_key": "Bu randevu için ödeme zaten kaydedilmiş.",
            "urun_kategori_kategori_adi_key": "Bu ürün kategorisi adı zaten kullanılıyor.",
            "tedarikci_tedarikci_adi_key": "Bu tedarikçi adı zaten kullanılıyor.",
            "urun_urun_adi_key": "Bu ürün adı zaten kullanılıyor.",
        }.get(error.diag.constraint_name, "Bu kayıt zaten mevcut.")
    elif isinstance(error, errors.StringDataRightTruncation):
        code, message = 422, "Metin izin verilen uzunluğu aşıyor."
    elif isinstance(error, (psycopg.DataError, errors.CheckViolation, errors.NotNullViolation)):
        code = 422
        message = {
            "calisma_saati_check": "Başlangıç saati bitiş saatinden önce olmalıdır.",
            "personel_check": "İşten ayrılma tarihi işe başlama tarihinden önce olamaz.",
            "hizmet_fiyat_check": "Hizmet fiyatı sıfırdan büyük olmalıdır.",
            "hizmet_sure_dakika_check": "Hizmet süresi pozitif bir tam sayı olmalıdır.",
            "stok_hareket_miktar_check": "Miktar pozitif bir tam sayı olmalıdır.",
            "stok_hareket_hareket_turu_check": "Hareket türü Giriş veya Çıkış olmalıdır.",
        }.get(error.diag.constraint_name, "Girilen değer veritabanı kurallarına uymuyor.")
    elif isinstance(error, errors.RaiseException):
        primary = error.diag.message_primary
        if primary == AKTIF_UZMANLIK_HATASI and request.scope.get("endpoint") is hizmet_sil:
            # Hizmet silinirken uzmanlık CASCADE yoluyla kaldırılmaya çalışılır.
            code, message = YABANCI_ANAHTAR_HATALARI["randevu_hizmet_hizmet_id_fkey"]
        elif primary == STOK_PERSONEL_HATASI:
            code, message = 409, "İşten ayrılmış veya işe henüz başlamamış personel stok hareketi oluşturamaz."
        else:
            code = IS_KURALI_TRIGGER_HATALARI.get(primary, 409)
            message = (
                primary if primary in IS_KURALI_TRIGGER_HATALARI
                else "Veritabanı iş kuralı nedeniyle işlem tamamlanamadı."
            )
    elif isinstance(error, psycopg.IntegrityError):
        code, message = 409, "Veritabanı iş kuralı nedeniyle işlem tamamlanamadı."
    elif isinstance(error, (psycopg.OperationalError, psycopg.InterfaceError)):
        code, message = 503, BAGLANTI_YOK
    else:
        logger.error("Beklenmeyen PostgreSQL hatası (%s).", error.sqlstate)
        code, message = 500, "Veritabanı işlemi tamamlanamadı."
    return JSONResponse(status_code=code, content={"detail": message})


@app.get("/api/health")
def health():
    """Bağlantının canlı oturum bilgilerini döndürür."""
    try:
        with transaction() as connection:
            with connection.cursor(row_factory=dict_row) as cursor:
                cursor.execute(
                    """
                    SELECT current_database() AS database,
                           current_user AS db_user,
                           current_setting('transaction_isolation') AS isolation_level,
                           current_setting('TimeZone') AS timezone
                    """
                )
                settings = cursor.fetchone()
    except (DatabaseConfigurationError, psycopg.Error) as error:
        raise HTTPException(
            status_code=503, detail="Veritabanı bağlantısı kullanılamıyor."
        ) from error

    return {"status": "ok", **settings}


@app.get("/api/musteriler", response_model=list[MusteriBilgisi], responses=hata_yanitlari(422))
def musterileri_listele(q: Annotated[str, Query(description="Ad, soyad veya telefon")] = ""):
    arama = q.strip()
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            MUSTERI_SELECT
            + f"""
            WHERE {metin_arama_kosulu("k.ad")}
               OR {metin_arama_kosulu("k.soyad")}
               OR strpos(k.telefon, %s) > 0
            ORDER BY k.kisi_id
            """,
            (arama, arama, arama),
        )
        return cursor.fetchall()


@app.get("/api/musteriler/{id}", response_model=MusteriBilgisi, responses=hata_yanitlari(404, 422))
def musteri_detayi(id: int):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(MUSTERI_SELECT + " WHERE k.kisi_id = %s", (id,))
        musteri = cursor.fetchone()
        if musteri is None:
            raise HTTPException(status_code=404, detail=MUSTERI_YOK)
        return musteri


@app.post("/api/musteriler", response_model=MusteriBilgisi, status_code=201, responses=hata_yanitlari(422))
def musteri_olustur(veri: MusteriGirdisi):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            "SELECT public.musteri_ekle(%s, %s, %s) AS kisi_id",
            (veri.ad, veri.soyad, veri.telefon),
        )
        kisi_id = cursor.fetchone()["kisi_id"]
        cursor.execute(MUSTERI_SELECT + " WHERE k.kisi_id = %s", (kisi_id,))
        return cursor.fetchone()


@app.put("/api/musteriler/{id}", response_model=MusteriBilgisi, responses=hata_yanitlari(404, 422))
def musteri_guncelle(id: int, veri: MusteriGirdisi):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            """
            UPDATE public.kisi AS k
            SET ad = %s, soyad = %s, telefon = %s
            FROM public.musteri AS m
            WHERE k.kisi_id = %s AND m.kisi_id = k.kisi_id
            RETURNING k.kisi_id, k.ad, k.soyad, k.telefon, m.kayit_tarihi
            """,
            (veri.ad, veri.soyad, veri.telefon, id),
        )
        musteri = cursor.fetchone()
        if musteri is None:
            raise HTTPException(status_code=404, detail=MUSTERI_YOK)
        return musteri


@app.delete("/api/musteriler/{id}", status_code=204, responses=hata_yanitlari(404, 409, 422))
def musteri_sil(id: int):
    with transaction() as connection:
        silinen = connection.execute(
            """
            DELETE FROM public.kisi AS k
            USING public.musteri AS m
            WHERE k.kisi_id = %s AND m.kisi_id = k.kisi_id
            RETURNING k.kisi_id
            """,
            (id,),
        ).fetchone()
        if silinen is None:
            raise HTTPException(status_code=404, detail=MUSTERI_YOK)
    return Response(status_code=204)


@app.get("/api/musteriler/{id}/notlar", response_model=list[MusteriNotu], responses=hata_yanitlari(404, 422))
def musteri_notlarini_listele(id: int, q: Annotated[str, Query(description="Not içeriği")] = ""):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            f"""
            SELECT n.not_id, n.musteri_id, n.not_icerigi, n.not_zamani
            FROM public.musteri AS m
            LEFT JOIN public.musteri_not AS n
              ON n.musteri_id = m.kisi_id AND {metin_arama_kosulu("n.not_icerigi")}
            WHERE m.kisi_id = %s
            ORDER BY n.not_zamani DESC, n.not_id DESC
            """,
            (q.strip(), id),
        )
        notlar = cursor.fetchall()
        if not notlar:
            raise HTTPException(status_code=404, detail=MUSTERI_YOK)
        return [not_kaydi for not_kaydi in notlar if not_kaydi["not_id"] is not None]


@app.post(
    "/api/musteriler/{id}/notlar",
    response_model=MusteriNotu,
    status_code=201,
    responses=hata_yanitlari(404, 422),
)
def musteri_notu_olustur(id: int, veri: NotGirdisi):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            """
            INSERT INTO public.musteri_not (musteri_id, not_icerigi)
            VALUES (%s, %s)
            RETURNING not_id, musteri_id, not_icerigi, not_zamani
            """,
            (id, veri.not_icerigi),
        )
        return cursor.fetchone()


@app.put("/api/musteriler/{id}/notlar/{not_id}", response_model=MusteriNotu, responses=hata_yanitlari(404, 422))
def musteri_notu_guncelle(id: int, not_id: int, veri: NotGirdisi):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            """
            UPDATE public.musteri_not
            SET not_icerigi = %s
            WHERE musteri_id = %s AND not_id = %s
            RETURNING not_id, musteri_id, not_icerigi, not_zamani
            """,
            (veri.not_icerigi, id, not_id),
        )
        not_kaydi = cursor.fetchone()
        if not_kaydi is None:
            raise HTTPException(status_code=404, detail=NOT_YOK)
        return not_kaydi


@app.delete("/api/musteriler/{id}/notlar/{not_id}", status_code=204, responses=hata_yanitlari(404, 422))
def musteri_notu_sil(id: int, not_id: int):
    with transaction() as connection:
        silinen = connection.execute(
            """
            DELETE FROM public.musteri_not
            WHERE musteri_id = %s AND not_id = %s
            RETURNING not_id
            """,
            (id, not_id),
        ).fetchone()
        if silinen is None:
            raise HTTPException(status_code=404, detail=NOT_YOK)
    return Response(status_code=204)


def personel_kaydini_getir(cursor, kisi_id: int):
    cursor.execute(PERSONEL_SELECT + " WHERE k.kisi_id = %s", (kisi_id,))
    personel = cursor.fetchone()
    if personel is None:
        raise HTTPException(status_code=404, detail=PERSONEL_YOK)
    return personel


@app.get("/api/personeller", response_model=list[PersonelBilgisi], responses=hata_yanitlari(422))
def personelleri_listele(
    q: Annotated[str, Query(description="Ad, soyad, telefon veya rol adı")] = "",
    rol_id: Optional[int] = None,
    durum: Optional[CalismaDurumu] = None,
):
    arama = q.strip()
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            "SELECT bilgi.* FROM (" + PERSONEL_SELECT + f""") AS bilgi
            WHERE ({metin_arama_kosulu("ad")}
                OR {metin_arama_kosulu("soyad")}
                OR strpos(telefon, %s) > 0
                OR {metin_arama_kosulu("rol_adi")})
              AND rol_id = COALESCE(%s, rol_id)
              AND calisma_durumu = COALESCE(%s, calisma_durumu)
            ORDER BY kisi_id
            """,
            (arama, arama, arama, arama, rol_id, durum),
        )
        return cursor.fetchall()


@app.get("/api/personeller/uzmanlik-hizmetleri", response_model=list[UzmanlikHizmeti])
def uzmanlik_hizmetlerini_listele():
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            """
            SELECT hizmet_id, hizmet_adi, aktif_mi
            FROM public.hizmet
            ORDER BY hizmet_adi, hizmet_id
            """
        )
        return cursor.fetchall()


@app.get("/api/personeller/{id}", response_model=PersonelBilgisi, responses=hata_yanitlari(404, 422))
def personel_detayi(id: int):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        return personel_kaydini_getir(cursor, id)


@app.post(
    "/api/personeller",
    response_model=PersonelBilgisi,
    status_code=201,
    responses=hata_yanitlari(404, 409, 422),
)
def personel_olustur(veri: PersonelGirdisi):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            "SELECT public.personel_ekle(%s, %s, %s, %s, %s) AS kisi_id",
            (veri.ad, veri.soyad, veri.telefon, veri.rol_id, veri.ise_baslama_tarihi),
        )
        kisi_id = cursor.fetchone()["kisi_id"]
        if veri.isten_ayrilma_tarihi is not None:
            cursor.execute(
                "UPDATE public.personel SET isten_ayrilma_tarihi = %s WHERE kisi_id = %s",
                (veri.isten_ayrilma_tarihi, kisi_id),
            )
        return personel_kaydini_getir(cursor, kisi_id)


@app.put("/api/personeller/{id}", response_model=PersonelBilgisi, responses=hata_yanitlari(404, 409, 422))
def personel_guncelle(id: int, veri: PersonelGirdisi):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            """
            UPDATE public.personel
            SET rol_id = %s, ise_baslama_tarihi = %s,
                isten_ayrilma_tarihi = CASE WHEN %s THEN %s ELSE isten_ayrilma_tarihi END
            WHERE kisi_id = %s
            RETURNING kisi_id
            """,
            (
                veri.rol_id, veri.ise_baslama_tarihi,
                "isten_ayrilma_tarihi" in veri.model_fields_set, veri.isten_ayrilma_tarihi, id,
            ),
        )
        if cursor.fetchone() is None:
            raise HTTPException(status_code=404, detail=PERSONEL_YOK)

        cursor.execute(
            "UPDATE public.kisi SET ad = %s, soyad = %s, telefon = %s WHERE kisi_id = %s",
            (veri.ad, veri.soyad, veri.telefon, id),
        )
        return personel_kaydini_getir(cursor, id)


@app.delete("/api/personeller/{id}", status_code=204, responses=hata_yanitlari(404, 409, 422))
def personel_sil(id: int):
    with transaction() as connection:
        deleted = connection.execute(
            """
            DELETE FROM public.kisi AS k
            USING public.personel AS p
            WHERE k.kisi_id = %s AND p.kisi_id = k.kisi_id
            RETURNING k.kisi_id
            """,
            (id,),
        ).fetchone()
        if deleted is None:
            raise HTTPException(status_code=404, detail=PERSONEL_YOK)
    return Response(status_code=204)


@app.get("/api/personel-rolleri", response_model=list[PersonelRolu])
def personel_rollerini_listele():
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            "SELECT rol_id, rol_adi FROM public.personel_rol ORDER BY rol_adi, rol_id"
        )
        return cursor.fetchall()


@app.post("/api/personel-rolleri", response_model=PersonelRolu, status_code=201, responses=hata_yanitlari(409, 422))
def personel_rolu_olustur(veri: RolGirdisi):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            "INSERT INTO public.personel_rol (rol_adi) VALUES (%s) RETURNING rol_id, rol_adi",
            (veri.rol_adi,),
        )
        return cursor.fetchone()


@app.put("/api/personel-rolleri/{id}", response_model=PersonelRolu, responses=hata_yanitlari(404, 409, 422))
def personel_rolu_guncelle(id: int, veri: RolGirdisi):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            "UPDATE public.personel_rol SET rol_adi = %s WHERE rol_id = %s RETURNING rol_id, rol_adi",
            (veri.rol_adi, id),
        )
        rol = cursor.fetchone()
        if rol is None:
            raise HTTPException(status_code=404, detail=ROL_YOK)
        return rol


@app.delete("/api/personel-rolleri/{id}", status_code=204, responses=hata_yanitlari(404, 409, 422))
def personel_rolu_sil(id: int):
    with transaction() as connection:
        deleted = connection.execute(
            "DELETE FROM public.personel_rol WHERE rol_id = %s RETURNING rol_id",
            (id,),
        ).fetchone()
        if deleted is None:
            raise HTTPException(status_code=404, detail=ROL_YOK)
    return Response(status_code=204)


@app.get(
    "/api/personeller/{id}/uzmanliklar",
    response_model=list[UzmanlikHizmeti],
    responses=hata_yanitlari(404, 422),
)
def personel_uzmanliklarini_listele(id: int, aktif_mi: Optional[bool] = None):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            """
            SELECT h.hizmet_id, h.hizmet_adi, h.aktif_mi
            FROM public.personel AS p
            LEFT JOIN public.personel_hizmet AS ph ON ph.personel_id = p.kisi_id
            LEFT JOIN public.hizmet AS h
              ON h.hizmet_id = ph.hizmet_id AND h.aktif_mi = COALESCE(%s, h.aktif_mi)
            WHERE p.kisi_id = %s
            ORDER BY h.hizmet_adi, h.hizmet_id
            """,
            (aktif_mi, id),
        )
        uzmanliklar = cursor.fetchall()
        if not uzmanliklar:
            raise HTTPException(status_code=404, detail=PERSONEL_YOK)
        return [uzmanlik for uzmanlik in uzmanliklar if uzmanlik["hizmet_id"] is not None]


@app.post(
    "/api/personeller/{id}/uzmanliklar",
    response_model=UzmanlikHizmeti,
    status_code=201,
    responses=hata_yanitlari(404, 409, 422),
)
def personel_uzmanligi_ekle(id: int, veri: UzmanlikGirdisi):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            """
            INSERT INTO public.personel_hizmet (personel_id, hizmet_id)
            VALUES (%s, %s)
            """,
            (id, veri.hizmet_id),
        )
        cursor.execute(
            "SELECT hizmet_id, hizmet_adi, aktif_mi FROM public.hizmet WHERE hizmet_id = %s",
            (veri.hizmet_id,),
        )
        return cursor.fetchone()


@app.delete(
    "/api/personeller/{id}/uzmanliklar/{hizmet_id}",
    status_code=204,
    responses=hata_yanitlari(404, 409, 422),
)
def personel_uzmanligi_sil(id: int, hizmet_id: int):
    with transaction() as connection:
        deleted = connection.execute(
            """
            DELETE FROM public.personel_hizmet
            WHERE personel_id = %s AND hizmet_id = %s
            RETURNING hizmet_id
            """,
            (id, hizmet_id),
        ).fetchone()
        if deleted is None:
            raise HTTPException(status_code=404, detail="Personelin bu hizmette uzmanlığı bulunamadı.")
    return Response(status_code=204)


@app.get(
    "/api/personeller/{id}/calisma-saatleri",
    response_model=list[CalismaSaati],
    responses=hata_yanitlari(404, 422),
)
def personel_calisma_saatlerini_listele(id: int):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            """
            SELECT c.personel_id, c.haftanin_gunu,
                   c.baslangic_saati::text AS baslangic_saati, c.bitis_saati::text AS bitis_saati
            FROM public.personel AS p
            LEFT JOIN public.calisma_saati AS c ON c.personel_id = p.kisi_id
            WHERE p.kisi_id = %s
            ORDER BY c.haftanin_gunu
            """,
            (id,),
        )
        saatler = cursor.fetchall()
        if not saatler:
            raise HTTPException(status_code=404, detail=PERSONEL_YOK)
        return [aralik for aralik in saatler if aralik["haftanin_gunu"] is not None]


@app.post(
    "/api/personeller/{id}/calisma-saatleri",
    response_model=CalismaSaati,
    status_code=201,
    responses=hata_yanitlari(404, 409, 422),
)
def personel_calisma_saati_ekle(id: int, veri: CalismaSaatiGirdisi):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            """
            INSERT INTO public.calisma_saati (personel_id, haftanin_gunu, baslangic_saati, bitis_saati)
            VALUES (%s, %s, %s::time, %s::time)
            RETURNING personel_id, haftanin_gunu,
                      baslangic_saati::text AS baslangic_saati, bitis_saati::text AS bitis_saati
            """,
            (id, veri.haftanin_gunu, veri.baslangic_saati, veri.bitis_saati),
        )
        return cursor.fetchone()


@app.put(
    "/api/personeller/{id}/calisma-saatleri/{gun}",
    response_model=CalismaSaati,
    responses=hata_yanitlari(404, 409, 422),
)
def personel_calisma_saati_guncelle(
    id: int, gun: Annotated[int, Path(ge=1, le=7)], veri: SaatAraligiGirdisi
):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            """
            UPDATE public.calisma_saati
            SET baslangic_saati = %s::time, bitis_saati = %s::time
            WHERE personel_id = %s AND haftanin_gunu = %s
            RETURNING personel_id, haftanin_gunu,
                      baslangic_saati::text AS baslangic_saati, bitis_saati::text AS bitis_saati
            """,
            (veri.baslangic_saati, veri.bitis_saati, id, gun),
        )
        aralik = cursor.fetchone()
        if aralik is None:
            raise HTTPException(status_code=404, detail="Bu gün için çalışma saati bulunamadı.")
        return aralik


@app.delete(
    "/api/personeller/{id}/calisma-saatleri/{gun}",
    status_code=204,
    responses=hata_yanitlari(404, 409, 422),
)
def personel_calisma_saati_sil(id: int, gun: Annotated[int, Path(ge=1, le=7)]):
    with transaction() as connection:
        deleted = connection.execute(
            """
            DELETE FROM public.calisma_saati
            WHERE personel_id = %s AND haftanin_gunu = %s
            RETURNING haftanin_gunu
            """,
            (id, gun),
        ).fetchone()
        if deleted is None:
            raise HTTPException(status_code=404, detail="Bu gün için çalışma saati bulunamadı.")
    return Response(status_code=204)


@app.get("/api/hizmet-kategorileri", response_model=list[HizmetKategoriBilgisi], responses=hata_yanitlari(422))
def hizmet_kategorilerini_listele(
    q: Annotated[str, Query(description="Kategori adı")] = "",
):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            f"""
            SELECT kategori_id, kategori_adi
            FROM public.hizmet_kategori
            WHERE {metin_arama_kosulu("kategori_adi")}
            ORDER BY kategori_adi, kategori_id
            """,
            (q.strip(),),
        )
        return cursor.fetchall()


@app.post(
    "/api/hizmet-kategorileri",
    response_model=HizmetKategoriBilgisi,
    status_code=201,
    responses=hata_yanitlari(409, 422),
)
def hizmet_kategorisi_olustur(veri: HizmetKategoriGirdisi):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            """
            INSERT INTO public.hizmet_kategori (kategori_adi)
            VALUES (%s)
            RETURNING kategori_id, kategori_adi
            """,
            (veri.kategori_adi,),
        )
        return cursor.fetchone()


@app.put(
    "/api/hizmet-kategorileri/{id}",
    response_model=HizmetKategoriBilgisi,
    responses=hata_yanitlari(404, 409, 422),
)
def hizmet_kategorisi_guncelle(id: int, veri: HizmetKategoriGirdisi):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            """
            UPDATE public.hizmet_kategori
            SET kategori_adi = %s
            WHERE kategori_id = %s
            RETURNING kategori_id, kategori_adi
            """,
            (veri.kategori_adi, id),
        )
        kategori = cursor.fetchone()
        if kategori is None:
            raise HTTPException(status_code=404, detail=HIZMET_KATEGORISI_YOK)
        return kategori


@app.delete("/api/hizmet-kategorileri/{id}", status_code=204, responses=hata_yanitlari(404, 409, 422))
def hizmet_kategorisi_sil(id: int):
    with transaction() as connection:
        silinen = connection.execute(
            "DELETE FROM public.hizmet_kategori WHERE kategori_id = %s RETURNING kategori_id",
            (id,),
        ).fetchone()
        if silinen is None:
            raise HTTPException(status_code=404, detail=HIZMET_KATEGORISI_YOK)
    return Response(status_code=204)


def hizmet_kaydini_getir(cursor, hizmet_id: int):
    cursor.execute(HIZMET_SELECT + " WHERE h.hizmet_id = %s", (hizmet_id,))
    hizmet = cursor.fetchone()
    if hizmet is None:
        raise HTTPException(status_code=404, detail=HIZMET_YOK)
    return hizmet


@app.get("/api/hizmetler", response_model=list[HizmetBilgisi], responses=hata_yanitlari(422))
def hizmetleri_listele(
    q: Annotated[str, Query(description="Hizmet adı")] = "",
    kategori_id: Optional[int] = None,
    aktif_mi: Optional[bool] = None,
):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            HIZMET_SELECT
            + f"""
            WHERE {metin_arama_kosulu("h.hizmet_adi")}
              AND h.kategori_id = COALESCE(%s, h.kategori_id)
              AND h.aktif_mi = COALESCE(%s, h.aktif_mi)
            ORDER BY h.hizmet_id
            """,
            (q.strip(), kategori_id, aktif_mi),
        )
        return cursor.fetchall()


@app.get("/api/hizmetler/{id}", response_model=HizmetBilgisi, responses=hata_yanitlari(404, 422))
def hizmet_detayi(id: int):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        return hizmet_kaydini_getir(cursor, id)


@app.post("/api/hizmetler", response_model=HizmetBilgisi, status_code=201, responses=hata_yanitlari(404, 409, 422))
def hizmet_olustur(veri: HizmetGirdisi):
    parametreler = [veri.kategori_id, veri.hizmet_adi, veri.fiyat, veri.sure_dakika]
    aktif_degeri = sql.SQL("DEFAULT")
    if veri.aktif_mi is not None:
        aktif_degeri = sql.Placeholder()
        parametreler.append(veri.aktif_mi)

    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            sql.SQL(
                """
                INSERT INTO public.hizmet (kategori_id, hizmet_adi, fiyat, sure_dakika, aktif_mi)
                VALUES (%s, %s, %s, %s, {})
                RETURNING hizmet_id
                """
            ).format(aktif_degeri),
            parametreler,
        )
        hizmet_id = cursor.fetchone()["hizmet_id"]
        return hizmet_kaydini_getir(cursor, hizmet_id)


@app.put("/api/hizmetler/{id}", response_model=HizmetBilgisi, responses=hata_yanitlari(404, 409, 422))
def hizmet_guncelle(id: int, veri: HizmetGirdisi):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            """
            UPDATE public.hizmet
            SET kategori_id = %s, hizmet_adi = %s, fiyat = %s, sure_dakika = %s,
                aktif_mi = COALESCE(%s, aktif_mi)
            WHERE hizmet_id = %s
            RETURNING hizmet_id
            """,
            (veri.kategori_id, veri.hizmet_adi, veri.fiyat, veri.sure_dakika, veri.aktif_mi, id),
        )
        if cursor.fetchone() is None:
            raise HTTPException(status_code=404, detail=HIZMET_YOK)
        return hizmet_kaydini_getir(cursor, id)


@app.delete("/api/hizmetler/{id}", status_code=204, responses=hata_yanitlari(404, 409, 422))
def hizmet_sil(id: int):
    with transaction() as connection:
        silinen = connection.execute(
            "DELETE FROM public.hizmet WHERE hizmet_id = %s RETURNING hizmet_id",
            (id,),
        ).fetchone()
        if silinen is None:
            raise HTTPException(status_code=404, detail=HIZMET_YOK)
    return Response(status_code=204)


def randevu_kaydini_getir(cursor, randevu_id: int):
    cursor.execute(RANDEVU_SELECT + " WHERE r.randevu_id = %s", (randevu_id,))
    randevu = cursor.fetchone()
    if randevu is None:
        raise HTTPException(status_code=404, detail=RANDEVU_YOK)
    return randevu


@app.get("/api/randevular", response_model=list[RandevuBilgisi], responses=hata_yanitlari(422))
def randevulari_listele(
    q: Annotated[str, Query(description="Müşteri adı ve soyadı")] = "",
    personel_id: Optional[int] = None,
    durum_id: Optional[int] = None,
    tarih: Optional[date] = None,
    baslangic_tarihi: Optional[date] = None,
    bitis_tarihi: Optional[date] = None,
):
    if tarih is not None and (baslangic_tarihi is not None or bitis_tarihi is not None):
        raise HTTPException(status_code=422, detail="Tek tarih veya tarih aralığı seçin.")
    ilk_gun = tarih or baslangic_tarihi
    son_gun = tarih or bitis_tarihi
    if ilk_gun is not None and son_gun is not None and ilk_gun > son_gun:
        raise HTTPException(status_code=422, detail="Başlangıç tarihi bitiş tarihinden sonra olamaz.")

    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            RANDEVU_SELECT
            + f"""
            WHERE {metin_arama_kosulu("concat_ws(' ', mk.ad, mk.soyad)")}
              AND r.personel_id = COALESCE(%s, r.personel_id)
              AND r.durum_id = COALESCE(%s, r.durum_id)
              AND r.baslangic_zamani >= COALESCE(%s::date, '-infinity'::date)
              AND r.baslangic_zamani < COALESCE(%s::date + 1, 'infinity'::date)
            ORDER BY r.baslangic_zamani, r.randevu_id
            """,
            (q.strip(), personel_id, durum_id, ilk_gun, son_gun),
        )
        return cursor.fetchall()


@app.get("/api/randevular/{id}", response_model=RandevuBilgisi, responses=hata_yanitlari(404, 422))
def randevu_detayi(id: int):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        return randevu_kaydini_getir(cursor, id)


@app.post(
    "/api/randevular",
    response_model=RandevuBilgisi,
    status_code=201,
    responses=hata_yanitlari(404, 409, 422),
)
def randevu_olustur(veri: RandevuGirdisi):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            """
            SELECT EXISTS (SELECT FROM public.musteri WHERE kisi_id = %s) AS musteri_var,
                   EXISTS (SELECT FROM public.personel WHERE kisi_id = %s) AS personel_var
            """,
            (veri.musteri_id, veri.personel_id),
        )
        secim = cursor.fetchone()
        if not secim["musteri_var"]:
            raise HTTPException(status_code=404, detail=MUSTERI_YOK)
        if not secim["personel_var"]:
            raise HTTPException(status_code=404, detail=PERSONEL_YOK)

        cursor.execute(
            "SELECT public.randevu_olustur(%s, %s, %s, %s::integer[]) AS randevu_id",
            (veri.musteri_id, veri.personel_id, veri.baslangic_zamani, veri.hizmet_idleri),
        )
        return randevu_kaydini_getir(cursor, cursor.fetchone()["randevu_id"])


@app.put("/api/randevular/{id}/zaman", response_model=RandevuBilgisi, responses=hata_yanitlari(404, 409, 422))
def randevu_zamanini_degistir(id: int, veri: RandevuZamanGirdisi):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            "UPDATE public.randevu SET baslangic_zamani = %s WHERE randevu_id = %s RETURNING randevu_id",
            (veri.baslangic_zamani, id),
        )
        if cursor.fetchone() is None:
            raise HTTPException(status_code=404, detail=RANDEVU_YOK)
        return randevu_kaydini_getir(cursor, id)


def randevu_durumunu_degistir(randevu_id: int, durum_id: int):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            "UPDATE public.randevu SET durum_id = %s WHERE randevu_id = %s RETURNING randevu_id",
            (durum_id, randevu_id),
        )
        if cursor.fetchone() is None:
            raise HTTPException(status_code=404, detail=RANDEVU_YOK)
        return randevu_kaydini_getir(cursor, randevu_id)


@app.patch("/api/randevular/{id}/tamamla", response_model=RandevuBilgisi, responses=hata_yanitlari(404, 409, 422))
def randevu_tamamla(id: int):
    return randevu_durumunu_degistir(id, 2)


@app.patch("/api/randevular/{id}/iptal", response_model=RandevuBilgisi, responses=hata_yanitlari(404, 409, 422))
def randevu_iptal_et(id: int):
    return randevu_durumunu_degistir(id, 3)


@app.get("/api/randevu-durumlari", response_model=list[RandevuDurumu])
def randevu_durumlarini_listele():
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute("SELECT durum_id, durum_adi FROM public.randevu_durum ORDER BY durum_id")
        return cursor.fetchall()


def odeme_kaydini_getir(cursor, odeme_id: int):
    cursor.execute(ODEME_SELECT + " WHERE o.odeme_id = %s", (odeme_id,))
    odeme = cursor.fetchone()
    if odeme is None:
        raise HTTPException(status_code=404, detail=ODEME_YOK)
    return odeme


@app.get("/api/odemeler", response_model=list[OdemeBilgisi], responses=hata_yanitlari(422))
def odemeleri_listele(
    q: Annotated[str, Query(description="Müşteri adı ve soyadı")] = "",
    yontem_id: Optional[int] = None,
    baslangic_tarihi: Optional[date] = None,
    bitis_tarihi: Optional[date] = None,
):
    if baslangic_tarihi is not None and bitis_tarihi is not None and baslangic_tarihi > bitis_tarihi:
        raise HTTPException(status_code=422, detail="Başlangıç tarihi bitiş tarihinden sonra olamaz.")

    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            ODEME_SELECT
            + f"""
            WHERE {metin_arama_kosulu("concat_ws(' ', mk.ad, mk.soyad)")}
              AND o.yontem_id = COALESCE(%s, o.yontem_id)
              AND o.odeme_zamani >= COALESCE(%s::date, '-infinity'::date)
              AND o.odeme_zamani < COALESCE(%s::date + 1, 'infinity'::date)
            ORDER BY o.odeme_zamani DESC, o.odeme_id DESC
            """,
            (q.strip(), yontem_id, baslangic_tarihi, bitis_tarihi),
        )
        return cursor.fetchall()


@app.get("/api/odemeler/{id}", response_model=OdemeBilgisi, responses=hata_yanitlari(404, 422))
def odeme_detayi(id: int):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        return odeme_kaydini_getir(cursor, id)


@app.post("/api/odemeler", response_model=OdemeBilgisi, status_code=201, responses=hata_yanitlari(404, 409, 422))
def odeme_olustur(veri: OdemeGirdisi):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            """
            INSERT INTO public.odeme (randevu_id, yontem_id)
            SELECT randevu_id, %s FROM public.randevu WHERE randevu_id = %s
            RETURNING odeme_id
            """,
            (veri.yontem_id, veri.randevu_id),
        )
        odeme = cursor.fetchone()
        if odeme is None:
            raise HTTPException(status_code=404, detail=RANDEVU_YOK)
        return odeme_kaydini_getir(cursor, odeme["odeme_id"])


@app.put("/api/odemeler/{id}", response_model=OdemeBilgisi, responses=hata_yanitlari(404, 422))
def odeme_yontemini_guncelle(id: int, veri: OdemeYontemiGirdisi):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            "UPDATE public.odeme SET yontem_id = %s WHERE odeme_id = %s RETURNING odeme_id",
            (veri.yontem_id, id),
        )
        if cursor.fetchone() is None:
            raise HTTPException(status_code=404, detail=ODEME_YOK)
        return odeme_kaydini_getir(cursor, id)


@app.get("/api/odeme-bekleyenler", response_model=list[OdemeBekleyenRandevu])
def odeme_bekleyenleri_listele():
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            """
            SELECT randevu_id, musteri_id, ad, soyad, baslangic_zamani, toplam_tutar
            FROM public.odeme_bekleyenler()
            ORDER BY baslangic_zamani, randevu_id
            """
        )
        return cursor.fetchall()


@app.get("/api/odeme-yontemleri", response_model=list[OdemeYontemiBilgisi])
def odeme_yontemlerini_listele():
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute("SELECT yontem_id, yontem_adi FROM public.odeme_yontemi ORDER BY yontem_id")
        return cursor.fetchall()


@app.get("/api/urun-kategorileri", response_model=list[UrunKategoriBilgisi], responses=hata_yanitlari(422))
def urun_kategorilerini_listele(
    q: Annotated[str, Query(description="Kategori adı")] = "",
):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            f"""
            SELECT kategori_id, kategori_adi
            FROM public.urun_kategori
            WHERE {metin_arama_kosulu("kategori_adi")}
            ORDER BY kategori_adi, kategori_id
            """,
            (q.strip(),),
        )
        return cursor.fetchall()


@app.post(
    "/api/urun-kategorileri",
    response_model=UrunKategoriBilgisi,
    status_code=201,
    responses=hata_yanitlari(409, 422),
)
def urun_kategorisi_olustur(veri: UrunKategoriGirdisi):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            """
            INSERT INTO public.urun_kategori (kategori_adi)
            VALUES (%s)
            RETURNING kategori_id, kategori_adi
            """,
            (veri.kategori_adi,),
        )
        return cursor.fetchone()


@app.put("/api/urun-kategorileri/{id}", response_model=UrunKategoriBilgisi, responses=hata_yanitlari(404, 409, 422))
def urun_kategorisi_guncelle(id: int, veri: UrunKategoriGirdisi):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            """
            UPDATE public.urun_kategori SET kategori_adi = %s
            WHERE kategori_id = %s
            RETURNING kategori_id, kategori_adi
            """,
            (veri.kategori_adi, id),
        )
        kategori = cursor.fetchone()
        if kategori is None:
            raise HTTPException(status_code=404, detail=URUN_KATEGORISI_YOK)
        return kategori


@app.delete("/api/urun-kategorileri/{id}", status_code=204, responses=hata_yanitlari(404, 409, 422))
def urun_kategorisi_sil(id: int):
    with transaction() as connection:
        silinen = connection.execute(
            "DELETE FROM public.urun_kategori WHERE kategori_id = %s RETURNING kategori_id",
            (id,),
        ).fetchone()
        if silinen is None:
            raise HTTPException(status_code=404, detail=URUN_KATEGORISI_YOK)
    return Response(status_code=204)


@app.get("/api/tedarikciler", response_model=list[TedarikciBilgisi], responses=hata_yanitlari(422))
def tedarikcileri_listele(
    q: Annotated[str, Query(description="Tedarikçi adı veya telefon")] = "",
):
    arama = q.strip()
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            f"""
            SELECT tedarikci_id, tedarikci_adi, telefon
            FROM public.tedarikci
            WHERE {metin_arama_kosulu("tedarikci_adi")} OR strpos(telefon, %s) > 0
            ORDER BY tedarikci_adi, tedarikci_id
            """,
            (arama, arama),
        )
        return cursor.fetchall()


@app.get("/api/tedarikciler/{id}", response_model=TedarikciBilgisi, responses=hata_yanitlari(404, 422))
def tedarikci_detayi(id: int):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            "SELECT tedarikci_id, tedarikci_adi, telefon FROM public.tedarikci WHERE tedarikci_id = %s",
            (id,),
        )
        tedarikci = cursor.fetchone()
        if tedarikci is None:
            raise HTTPException(status_code=404, detail=TEDARIKCI_YOK)
        return tedarikci


@app.post("/api/tedarikciler", response_model=TedarikciBilgisi, status_code=201, responses=hata_yanitlari(409, 422))
def tedarikci_olustur(veri: TedarikciGirdisi):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            """
            INSERT INTO public.tedarikci (tedarikci_adi, telefon)
            VALUES (%s, %s)
            RETURNING tedarikci_id, tedarikci_adi, telefon
            """,
            (veri.tedarikci_adi, veri.telefon),
        )
        return cursor.fetchone()


@app.put("/api/tedarikciler/{id}", response_model=TedarikciBilgisi, responses=hata_yanitlari(404, 409, 422))
def tedarikci_guncelle(id: int, veri: TedarikciGirdisi):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            """
            UPDATE public.tedarikci SET tedarikci_adi = %s, telefon = %s
            WHERE tedarikci_id = %s
            RETURNING tedarikci_id, tedarikci_adi, telefon
            """,
            (veri.tedarikci_adi, veri.telefon, id),
        )
        tedarikci = cursor.fetchone()
        if tedarikci is None:
            raise HTTPException(status_code=404, detail=TEDARIKCI_YOK)
        return tedarikci


@app.delete("/api/tedarikciler/{id}", status_code=204, responses=hata_yanitlari(404, 409, 422))
def tedarikci_sil(id: int):
    with transaction() as connection:
        silinen = connection.execute(
            "DELETE FROM public.tedarikci WHERE tedarikci_id = %s RETURNING tedarikci_id",
            (id,),
        ).fetchone()
        if silinen is None:
            raise HTTPException(status_code=404, detail=TEDARIKCI_YOK)
    return Response(status_code=204)


def urun_kaydini_getir(cursor, urun_id: int):
    cursor.execute(URUN_SELECT + " WHERE u.urun_id = %s", (urun_id,))
    urun = cursor.fetchone()
    if urun is None:
        raise HTTPException(status_code=404, detail=URUN_YOK)
    return urun


@app.get("/api/urunler", response_model=list[UrunBilgisi], responses=hata_yanitlari(422))
def urunleri_listele(
    q: Annotated[str, Query(description="Ürün adı")] = "",
    kategori_id: Optional[int] = None,
    tedarikci_id: Optional[int] = None,
    aktif_mi: Optional[bool] = None,
):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            URUN_SELECT
            + f"""
            WHERE {metin_arama_kosulu("u.urun_adi")}
              AND u.kategori_id = COALESCE(%s, u.kategori_id)
              AND u.tedarikci_id = COALESCE(%s, u.tedarikci_id)
              AND u.aktif_mi = COALESCE(%s, u.aktif_mi)
            ORDER BY u.urun_id
            """,
            (q.strip(), kategori_id, tedarikci_id, aktif_mi),
        )
        return cursor.fetchall()


@app.get("/api/urunler/{id}", response_model=UrunBilgisi, responses=hata_yanitlari(404, 422))
def urun_detayi(id: int):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        return urun_kaydini_getir(cursor, id)


@app.post("/api/urunler", response_model=UrunBilgisi, status_code=201, responses=hata_yanitlari(404, 409, 422))
def urun_olustur(veri: UrunGirdisi):
    parametreler = [veri.kategori_id, veri.tedarikci_id, veri.urun_adi]
    aktif_degeri = sql.SQL("DEFAULT")
    if veri.aktif_mi is not None:
        aktif_degeri = sql.Placeholder()
        parametreler.append(veri.aktif_mi)

    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            sql.SQL(
                """
                INSERT INTO public.urun (kategori_id, tedarikci_id, urun_adi, aktif_mi)
                VALUES (%s, %s, %s, {})
                RETURNING urun_id
                """
            ).format(aktif_degeri),
            parametreler,
        )
        return urun_kaydini_getir(cursor, cursor.fetchone()["urun_id"])


@app.put("/api/urunler/{id}", response_model=UrunBilgisi, responses=hata_yanitlari(404, 409, 422))
def urun_guncelle(id: int, veri: UrunGirdisi):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            """
            UPDATE public.urun
            SET kategori_id = %s, tedarikci_id = %s, urun_adi = %s,
                aktif_mi = COALESCE(%s, aktif_mi)
            WHERE urun_id = %s
            RETURNING urun_id
            """,
            (veri.kategori_id, veri.tedarikci_id, veri.urun_adi, veri.aktif_mi, id),
        )
        if cursor.fetchone() is None:
            raise HTTPException(status_code=404, detail=URUN_YOK)
        return urun_kaydini_getir(cursor, id)


@app.delete("/api/urunler/{id}", status_code=204, responses=hata_yanitlari(404, 409, 422))
def urun_sil(id: int):
    with transaction() as connection:
        silinen = connection.execute(
            "DELETE FROM public.urun WHERE urun_id = %s RETURNING urun_id",
            (id,),
        ).fetchone()
        if silinen is None:
            raise HTTPException(status_code=404, detail=URUN_YOK)
    return Response(status_code=204)


def stok_hareketi_kaydini_getir(cursor, hareket_id: int):
    cursor.execute(STOK_HAREKETI_SELECT + " WHERE s.hareket_id = %s", (hareket_id,))
    hareket = cursor.fetchone()
    if hareket is None:
        raise HTTPException(status_code=404, detail=STOK_HAREKETI_YOK)
    return hareket


@app.get("/api/stok-hareketleri", response_model=list[StokHareketiBilgisi], responses=hata_yanitlari(422))
def stok_hareketlerini_listele(
    q: Annotated[str, Query(description="Ürün adı veya personel adı ve soyadı")] = "",
    urun_id: Optional[int] = None,
    personel_id: Optional[int] = None,
    hareket_turu: Optional[StokHareketTuru] = None,
    baslangic_tarihi: Optional[date] = None,
    bitis_tarihi: Optional[date] = None,
):
    if baslangic_tarihi is not None and bitis_tarihi is not None and baslangic_tarihi > bitis_tarihi:
        raise HTTPException(status_code=422, detail="Başlangıç tarihi bitiş tarihinden sonra olamaz.")
    arama = q.strip()
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            STOK_HAREKETI_SELECT
            + f"""
            WHERE ({metin_arama_kosulu("u.urun_adi")}
                OR {metin_arama_kosulu("concat_ws(' ', k.ad, k.soyad)")})
              AND s.urun_id = COALESCE(%s, s.urun_id)
              AND s.personel_id = COALESCE(%s, s.personel_id)
              AND s.hareket_turu = COALESCE(%s, s.hareket_turu)
              AND s.hareket_zamani >= COALESCE(%s::date, '-infinity'::date)
              AND s.hareket_zamani < COALESCE(%s::date + 1, 'infinity'::date)
            ORDER BY s.hareket_zamani DESC, s.hareket_id DESC
            """,
            (arama, arama, urun_id, personel_id, hareket_turu, baslangic_tarihi, bitis_tarihi),
        )
        return cursor.fetchall()


@app.get("/api/stok-hareketleri/{id}", response_model=StokHareketiBilgisi, responses=hata_yanitlari(404, 422))
def stok_hareketi_detayi(id: int):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        return stok_hareketi_kaydini_getir(cursor, id)


@app.post(
    "/api/stok-hareketleri",
    response_model=StokHareketiSonucu,
    status_code=201,
    responses=hata_yanitlari(404, 409, 422),
)
def stok_hareketi_olustur(veri: StokHareketiGirdisi):
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute(
            """
            SELECT EXISTS (SELECT FROM public.urun WHERE urun_id = %s) AS urun_var,
                   EXISTS (SELECT FROM public.personel WHERE kisi_id = %s) AS personel_var
            """,
            (veri.urun_id, veri.personel_id),
        )
        secim = cursor.fetchone()
        if not secim["urun_var"]:
            raise HTTPException(status_code=404, detail=URUN_YOK)
        if not secim["personel_var"]:
            raise HTTPException(status_code=404, detail=PERSONEL_YOK)

        cursor.execute(
            """
            INSERT INTO public.stok_hareket (urun_id, personel_id, hareket_turu, miktar)
            VALUES (%s, %s, %s, %s)
            RETURNING hareket_id
            """,
            (veri.urun_id, veri.personel_id, veri.hareket_turu, veri.miktar),
        )
        return stok_hareketi_kaydini_getir(cursor, cursor.fetchone()["hareket_id"])


@app.get("/api/dashboard", response_model=DashboardBilgisi)
def dashboard():
    with transaction() as connection, connection.cursor(row_factory=dict_row) as cursor:
        cursor.execute("SET TRANSACTION READ ONLY")
        cursor.execute(DASHBOARD_SELECT)
        return cursor.fetchone()
