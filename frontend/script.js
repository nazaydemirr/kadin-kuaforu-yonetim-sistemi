"use strict";

const panel = document.querySelector("#dashboard");
const refresh = document.querySelector("#refresh");
const loading = document.querySelector("#loading");
const connectionError = document.querySelector("#connection-error");
const refreshStatus = document.querySelector("#refresh-status");
const dateLabel = document.querySelector("#panel-tarihi");
const appointmentsTable = document.querySelector("#appointments-table");
const appointmentsBody = document.querySelector("#appointments-body");
const appointmentsEmpty = document.querySelector("#appointments-empty");
const stockList = document.querySelector("#stock-list");
const stockEmpty = document.querySelector("#stock-empty");

const countFormat = new Intl.NumberFormat("tr-TR");
const moneyFormat = new Intl.NumberFormat("tr-TR", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const dateFormat = new Intl.DateTimeFormat("tr-TR", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
const statusClasses = { 1: "active", 2: "completed", 3: "cancelled" };
const columns = ["Müşteri", "Personel", "Hizmetler", "Başlangıç", "Bitiş", "Durum"];

function localTime(timestamp) {
  // PostgreSQL zaten İstanbul yerel saatini gönderir.
  const time = document.createElement("time");
  time.dateTime = timestamp;
  time.textContent = timestamp.slice(11, 16);
  return time;
}

function renderAppointments(appointments) {
  const rows = appointments.map((appointment) => {
    const status = document.createElement("span");
    status.className = "status";
    const statusClass = statusClasses[appointment.durum_id];
    if (statusClass) status.classList.add(statusClass);
    status.textContent = appointment.durum_adi;

    const row = document.createElement("tr");
    row.setAttribute("role", "row");
    const values = [
      `${appointment.musteri.ad} ${appointment.musteri.soyad}`,
      `${appointment.personel.ad} ${appointment.personel.soyad}`,
      appointment.hizmetler.map((service) => service.hizmet_adi).join(", "),
      localTime(appointment.baslangic_zamani),
      localTime(appointment.bitis_zamani),
      status,
    ];

    values.forEach((value, index) => {
      const cell = row.insertCell();
      cell.setAttribute("role", "cell");
      cell.dataset.label = columns[index];
      cell.append(value);
    });
    return row;
  });
  appointmentsBody.replaceChildren(...rows);
  appointmentsTable.hidden = rows.length === 0;
  appointmentsEmpty.hidden = rows.length !== 0;
}

function renderStock(stock) {
  const zeroStock = new Set(stock.sifir_stoklu_urunler.map((product) => product.urun_id));
  const items = stock.aktif_urunler.map((product) => {
    const item = document.createElement("li");
    item.className = "stock-item";
    const name = document.createElement("div");
    name.className = "stock-item-name";
    const title = document.createElement("p");
    title.textContent = product.urun_adi;
    name.append(title);

    if (zeroStock.has(product.urun_id)) {
      const flag = document.createElement("span");
      flag.className = "stock-flag";
      flag.textContent = "Stok yok";
      name.append(flag);
    }

    const amount = document.createElement("strong");
    amount.textContent = `${countFormat.format(product.stok_miktari)} adet`;
    item.append(name, amount);
    return item;
  });
  stockList.replaceChildren(...items);
  stockList.hidden = items.length === 0;
  stockEmpty.hidden = items.length !== 0;
}

function renderDashboard(data) {
  const stats = data.istatistikler;
  const formattedDate = dateFormat.format(new Date(`${data.tarih}T00:00:00Z`));
  renderAppointments(data.bugunku_randevular);
  renderStock(data.stok_ozeti);

  for (const value of document.querySelectorAll("[data-stat]")) {
    value.textContent = countFormat.format(stats[value.dataset.stat]);
  }
  for (const bar of document.querySelectorAll("[data-bar]")) {
    bar.style.flexGrow = stats[bar.dataset.bar];
  }
  document.querySelector("#pending-amount").textContent =
    `${moneyFormat.format(stats.toplam_bekleyen_odeme_tutari)}\u00a0₺`;

  dateLabel.dateTime = data.tarih;
  dateLabel.textContent = formattedDate;
  dateLabel.hidden = false;
  panel.hidden = false;
}

async function loadDashboard() {
  const initialLoad = panel.hidden;
  refresh.disabled = true;
  loading.hidden = !initialLoad;
  connectionError.hidden = true;
  refreshStatus.textContent = initialLoad ? "" : "Genel bakış yenileniyor…";
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);

  try {
    const response = await fetch("/api/dashboard", {
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    renderDashboard(await response.json());
    refreshStatus.textContent = initialLoad ? "Genel bakış yüklendi." : "Genel bakış yenilendi.";
  } catch {
    connectionError.textContent = initialLoad
      ? "Genel bakış yüklenemedi. Bağlantıyı kontrol edip Yenile’yi seçin."
      : "Genel bakış yenilenemedi. Son yüklenen bilgiler gösteriliyor.";
    connectionError.hidden = false;
    refreshStatus.textContent = "";
  } finally {
    clearTimeout(timeout);
    loading.hidden = true;
    refresh.disabled = false;
  }
}

refresh.addEventListener("click", loadDashboard);

const dashboardView = document.querySelector("#dashboard-view");
const customersView = document.querySelector("#customers-view");
const customerEditor = document.querySelector("#customer-editor");
const customerForm = document.querySelector("#customer-form");
const customerEditorLoading = document.querySelector("#customer-editor-loading");
const notesDialog = document.querySelector("#customer-notes");
const noteForm = document.querySelector("#note-form");
const deleteDialog = document.querySelector("#delete-dialog");
const deleteForm = document.querySelector("#delete-form");
const customerSuccess = document.querySelector("#customer-success");
const notesSuccess = document.querySelector("#notes-success");
const customerAdd = document.querySelector("#customer-add");
const noteAdd = document.querySelector("#note-add");
const baseCustomers = "/api/musteriler";

let editorId = null;
let detailRequest = null;
let notesCustomer = null;
let noteId = null;
let deleteTarget = null;
let activeView = "";
let viewVersion = 0;
const pendingSaves = new Map();

const fieldLabels = {
  ad: "Ad", soyad: "Soyad", telefon: "Telefon", not_icerigi: "Not içeriği",
  rol_id: "Rol", rol_adi: "Rol adı", hizmet_id: "Hizmet",
  ise_baslama_tarihi: "İşe başlama tarihi", isten_ayrilma_tarihi: "İşten ayrılma tarihi",
  haftanin_gunu: "Gün", baslangic_saati: "Başlangıç saati", bitis_saati: "Bitiş saati",
  hizmet_adi: "Hizmet adı", kategori_id: "Kategori", kategori_adi: "Kategori adı",
  fiyat: "Fiyat", sure_dakika: "Süre", aktif_mi: "Durum",
  musteri_id: "Müşteri", personel_id: "Personel", hizmet_idleri: "Hizmetler",
  baslangic_zamani: "Başlangıç zamanı", baslangic_tarihi: "İlk tarih", bitis_tarihi: "Son tarih",
  yontem_id: "Ödeme yöntemi", randevu_id: "Randevu",
  urun_adi: "Ürün adı", tedarikci_adi: "Tedarikçi adı", tedarikci_id: "Tedarikçi",
  urun_id: "Ürün", hareket_turu: "Hareket türü", miktar: "Miktar",
};

function showMessage(node, message = "") {
  node.textContent = message;
  node.hidden = !message;
}

async function requestJson(path, { method = "GET", body, controller = new AbortController() } = {}) {
  const headers = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const timeout = setTimeout(() => controller.abort(), 10000);

  try {
    let response;
    try {
      response = await fetch(path, {
        method, headers, signal: controller.signal, cache: "no-store",
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new Error(method === "GET"
        ? "Sunucuya ulaşılamadı. Bağlantıyı kontrol edip yeniden deneyin."
        : "İşlem sonucu alınamadı. Yeniden denemeden önce listeyi kontrol edin.");
    }
    if (response.status === 204) return;
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) {
      const detail = data?.detail;
      const message = Array.isArray(detail) ? detail.map((item) => {
        const field = fieldLabels[item.loc?.at(-1)];
        return field ? `${field} — ${item.msg}` : item.msg;
      }).join("\n") : detail;
      const failure = new Error(typeof message === "string" ? message : "İşlem tamamlanamadı. Yeniden deneyin.");
      failure.status = response.status;
      throw failure;
    }
    return data;
  } finally {
    clearTimeout(timeout);
  }
}

function createSearch(form, { path, loading, error, render, filters = () => [] }) {
  const input = form.elements.q;
  let timer;
  let request;

  function cancel() {
    clearTimeout(timer);
    request?.abort();
    request = null;
    loading.hidden = true;
  }

  async function run() {
    cancel();
    const currentPath = path();
    if (!currentPath) return;

    const controller = new AbortController();
    request = controller;
    const query = input.value.trim();
    const params = new URLSearchParams(filters().filter(([, value]) => value));
    if (query) params.set("q", query);
    const suffix = params.size ? `?${params}` : "";
    loading.hidden = false;
    showMessage(error);

    try {
      const results = await requestJson(currentPath + suffix, { controller });
      if (request === controller) render(results, params.size > 0);
    } catch (failure) {
      if (request === controller) showMessage(error, failure.message);
    } finally {
      if (request === controller) {
        request = null;
        loading.hidden = true;
      }
    }
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    run();
  });
  input.addEventListener("input", () => {
    cancel();
    timer = setTimeout(run, 250);
  });
  return { cancel, run, input };
}

function textButton(label, accessibleLabel, action, appearance = "") {
  const button = document.createElement("button");
  button.type = "button";
  button.className = ["action-button", appearance].filter(Boolean).join(" ");
  button.textContent = label;
  button.setAttribute("aria-label", accessibleLabel);
  button.addEventListener("click", action);
  return button;
}

function fullName(customer) {
  return `${customer.ad} ${customer.soyad}`;
}

function calendarDate(value) {
  return dateFormat.format(new Date(`${value.slice(0, 10)}T00:00:00Z`));
}

function renderCustomers(customers, query) {
  const rows = customers.map((customer) => {
    const name = fullName(customer);
    const date = document.createElement("time");
    date.dateTime = customer.kayit_tarihi;
    date.textContent = calendarDate(customer.kayit_tarihi);

    const actions = document.createElement("div");
    actions.className = "table-actions";
    actions.append(
      textButton("Notlar", `${name} — Notlar`, () => openNotes(customer), "notes-action"),
      textButton("Düzenle", `${name} — Düzenle`, () => openCustomerEditor(customer.kisi_id)),
      textButton("Sil", `${name} — Sil`, () => confirmDelete({
        path: `${baseCustomers}/${customer.kisi_id}`,
        title: "Müşteri silinsin mi?",
        description: `${name} ve müşteriye bağlı notlar kalıcı olarak silinecek.`,
        onSuccess: () => {
          showMessage(customerSuccess, `${name} silindi.`);
          customerSearch.run();
          customerSearch.input.focus();
        },
      }), "remove-action"),
    );

    const row = document.createElement("tr");
    row.setAttribute("role", "row");
    row.dataset.customerId = customer.kisi_id;
    const values = [name, customer.telefon, date, actions];
    ["Ad ve soyad", "Telefon", "Kayıt tarihi", "İşlemler"].forEach((label, index) => {
      const cell = row.insertCell();
      cell.setAttribute("role", "cell");
      cell.dataset.label = label;
      if (index === 1) cell.classList.add("customer-phone");
      cell.append(values[index]);
    });
    return row;
  });
  document.querySelector("#customers-body").replaceChildren(...rows);
  document.querySelector("#customers-table").hidden = rows.length === 0;
  document.querySelector("#customers-count").textContent = `${countFormat.format(rows.length)} müşteri`;
  showMessage(document.querySelector("#customers-empty"), rows.length ? "" : (
    query ? "Aramanızla eşleşen müşteri bulunamadı." : "Henüz müşteri kaydı yok."
  ));
}

const customerSearch = createSearch(document.querySelector("#customer-search"), {
  path: () => baseCustomers,
  loading: document.querySelector("#customers-loading"),
  error: document.querySelector("#customers-error"),
  render: renderCustomers,
});

function notesPath(customer) {
  return `${baseCustomers}/${customer.kisi_id}/notlar`;
}

function renderNotes(notes, query) {
  const customer = notesCustomer;
  const items = notes.map((note) => {
    const item = document.createElement("li");
    item.dataset.noteId = note.not_id;
    const content = document.createElement("p");
    content.textContent = note.not_icerigi;
    const footer = document.createElement("div");
    footer.className = "note-meta";
    const date = localTime(note.not_zamani);
    date.prepend(`${calendarDate(note.not_zamani)}, `);
    const actions = document.createElement("div");
    actions.className = "table-actions";
    actions.append(
      textButton("Düzenle", `${note.not_id} numaralı notu düzenle`, () => openNoteEditor(note)),
      textButton("Sil", `${note.not_id} numaralı notu sil`, () => confirmDelete({
        path: `${notesPath(customer)}/${note.not_id}`,
        title: "Müşteri notu silinsin mi?",
        description: `${fullName(customer)} için kaydedilen bu not kalıcı olarak silinecek.`,
        refreshRelated: () => refreshCustomerNotes(customer),
        onSuccess: () => {
          if (noteId === note.not_id) closeNoteEditor();
          showMessage(notesSuccess, "Not silindi.");
          noteSearch.run();
          noteSearch.input.focus();
        },
      }), "remove-action"),
    );
    footer.append(date, actions);
    item.append(content, footer);
    return item;
  });
  document.querySelector("#notes-list").replaceChildren(...items);
  showMessage(document.querySelector("#notes-empty"), items.length ? "" : (
    query ? "Aramanızla eşleşen not bulunamadı." : "Bu müşteriye ait not yok."
  ));
}

const noteSearch = createSearch(document.querySelector("#note-search"), {
  path: () => notesDialog.open && notesPath(notesCustomer),
  loading: document.querySelector("#notes-loading"),
  error: document.querySelector("#notes-error"),
  render: renderNotes,
});

function formError(form, message) {
  showMessage(form.querySelector(".form-error"), message);
}

async function save(form, request, onSuccess, refreshRelated) {
  if (pendingSaves.has(form)) return;
  const version = viewVersion;
  const view = activeView;
  const dialog = form.closest("dialog");
  const isCurrent = () => viewVersion === version && dialog.open;
  formError(form, "");
  form.dataset.busy = "true";
  const controls = [...form.querySelectorAll("button, input, select, textarea")].filter((el) => !el.disabled);
  controls.forEach((control) => { control.disabled = true; });
  const unlock = () => {
    if (pendingSaves.get(form) !== unlock) return;
    controls.forEach((control) => { control.disabled = false; });
    delete form.dataset.busy;
    pendingSaves.delete(form);
  };
  pendingSaves.set(form, unlock);

  let result;
  try {
    result = await request(isCurrent);
  } catch (failure) {
    if (isCurrent()) formError(form, failure.message);
    return;
  } finally {
    unlock();
  }
  if (isCurrent()) {
    onSuccess(result);
  } else if (view === activeView) {
    refreshViewLists(view);
    refreshRelated?.();
  }
}

async function openCustomerEditor(id = null) {
  cancelCustomerDetail();
  editorId = id;
  customerForm.reset();
  formError(customerForm, "");
  showMessage(customerSuccess);
  document.querySelector("#customer-editor-title").textContent = id === null
    ? "Yeni müşteri" : "Müşteriyi düzenle";
  const fields = customerForm.querySelector(".editor-fields");
  const button = customerForm.querySelector("[type=submit]");
  customerEditorLoading.hidden = id === null;
  fields.hidden = id !== null;
  button.disabled = id !== null;
  customerEditor.showModal();
  if (id === null) {
    customerForm.elements.ad.focus();
    return;
  }

  const controller = new AbortController();
  detailRequest = controller;
  try {
    const customer = await requestJson(`${baseCustomers}/${id}`, { controller });
    if (detailRequest !== controller || !customerEditor.open) return;
    for (const name of ["ad", "soyad", "telefon"]) customerForm.elements[name].value = customer[name];
    fields.hidden = false;
    button.disabled = false;
    customerForm.elements.ad.focus();
  } catch (failure) {
    if (detailRequest === controller && customerEditor.open) formError(customerForm, failure.message);
  } finally {
    if (detailRequest === controller) customerEditorLoading.hidden = true;
  }
}

function cancelCustomerDetail() {
  detailRequest?.abort();
  detailRequest = null;
}

customerAdd.addEventListener("click", () => openCustomerEditor());
customerEditor.addEventListener("close", () => {
  if (!customerEditor.open) cancelCustomerDetail();
});
customerForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (customerForm.querySelector("[type=submit]").disabled) return;
  const id = editorId;
  const body = Object.fromEntries(new FormData(customerForm));
  const path = id === null ? baseCustomers : `${baseCustomers}/${id}`;
  save(customerForm, () => requestJson(path, { method: id === null ? "POST" : "PUT", body }), (customer) => {
    customerEditor.close();
    showMessage(customerSuccess, `${fullName(customer)} ${id === null ? "eklendi" : "güncellendi"}.`);
    if (id === null) customerSearch.input.value = "";
    customerSearch.run();
    customerSearch.input.focus();
  });
});

function closeNoteEditor() {
  noteForm.hidden = true;
  noteForm.reset();
  noteId = null;
  formError(noteForm, "");
}

function openNotes(customer) {
  notesCustomer = customer;
  document.querySelector("#notes-customer-name").textContent = fullName(customer);
  document.querySelector("#notes-list").replaceChildren();
  showMessage(document.querySelector("#notes-empty"));
  showMessage(notesSuccess);
  closeNoteEditor();
  noteSearch.input.value = "";
  notesDialog.showModal();
  noteSearch.input.focus();
  noteSearch.run();
}

function openNoteEditor(note = null) {
  if (noteForm.dataset.busy) return;
  showMessage(notesSuccess);
  noteId = note?.not_id ?? null;
  document.querySelector("#note-editor-title").textContent = note ? "Notu düzenle" : "Yeni not";
  noteForm.elements.not_icerigi.value = note?.not_icerigi ?? "";
  formError(noteForm, "");
  noteForm.hidden = false;
  noteForm.elements.not_icerigi.focus();
}

noteAdd.addEventListener("click", () => openNoteEditor());
document.querySelector("#note-cancel").addEventListener("click", () => {
  closeNoteEditor();
  noteAdd.focus();
});
notesDialog.addEventListener("close", () => {
  if (!notesDialog.open) noteSearch.cancel();
});
function refreshCustomerNotes(customer) {
  if (notesDialog.open && notesCustomer.kisi_id === customer.kisi_id) noteSearch.run();
}

noteForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const id = noteId;
  const customer = notesCustomer;
  const body = Object.fromEntries(new FormData(noteForm));
  const base = notesPath(notesCustomer);
  const path = id === null ? base : `${base}/${id}`;
  save(noteForm, () => requestJson(path, { method: id === null ? "POST" : "PUT", body }), () => {
    closeNoteEditor();
    showMessage(notesSuccess, id === null ? "Not eklendi." : "Not güncellendi.");
    if (id === null) noteSearch.input.value = "";
    noteSearch.run();
    noteAdd.focus();
  }, () => refreshCustomerNotes(customer));
});

function confirmDelete(target) {
  if (notesDialog.open && noteForm.dataset.busy) return;
  showMessage(notesDialog.open ? notesSuccess : customerSuccess);
  openConfirmation(target);
}

function openConfirmation(target) {
  deleteTarget = target;
  document.querySelector("#delete-title").textContent = target.title;
  showMessage(document.querySelector("#delete-description"), target.description);
  const facts = document.querySelector("#confirmation-facts");
  facts.replaceChildren(...(target.facts ?? []));
  facts.hidden = !target.facts?.length;
  const submit = deleteForm.querySelector("[type=submit]");
  submit.textContent = target.label ?? "Sil";
  submit.classList.toggle("danger-button", !target.label);
  submit.classList.toggle("primary-button", Boolean(target.label));
  formError(deleteForm, "");
  deleteDialog.showModal();
}

deleteForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const target = deleteTarget;
  save(deleteForm, target.request ?? (() => requestJson(target.path, { method: "DELETE" })), (result) => {
    deleteDialog.close();
    target.onSuccess(result);
  }, target.refreshRelated);
});

customerSearch.input.addEventListener("input", () => showMessage(customerSuccess));
noteSearch.input.addEventListener("input", () => showMessage(notesSuccess));

const staffView = document.querySelector("#staff-view");
const staffForm = document.querySelector("#staff-form");
const staffEditor = staffForm.closest("dialog");
const roleForm = document.querySelector("#role-form");
const roleEditor = roleForm.closest("dialog");
const skillsDialog = document.querySelector("#staff-skills");
const skillForm = document.querySelector("#staff-skill-form");
const weekDialog = document.querySelector("#staff-week");
const hoursForm = document.querySelector("#hours-form");
const hoursEditor = hoursForm.closest("dialog");
const staffSuccess = document.querySelector("#staff-success");
const rolesSuccess = document.querySelector("#roles-success");
const skillsSuccess = document.querySelector("#staff-skills-success");
const weekSuccess = document.querySelector("#staff-week-success");
const staffBase = "/api/personeller";
const rolesPath = "/api/personel-rolleri";
const staffStatuses = { calisiyor: "Çalışıyor", baslamadi: "Henüz başlamadı", ayrildi: "Ayrıldı" };
const weekdays = ["Pazartesi", "Salı", "Çarşamba", "Perşembe", "Cuma", "Cumartesi", "Pazar"];
const personPath = (id) => `${staffBase}/${id}`;
const skillsPath = (id) => `${personPath(id)}/uzmanliklar`;
const hoursPath = (id) => `${personPath(id)}/calisma-saatleri`;
const staffFilterForm = document.querySelector("#staff-search");
const staffRoleFilter = staffFilterForm.elements.rol_id;
const departureDate = staffForm.elements.isten_ayrilma_tarihi;
const clearDeparture = document.querySelector("#staff-departure-clear");
let staffBeingEdited;
let roleBeingEdited;
let skillsStaff;
let weekStaff;
let hoursBeingEdited;

function actionsGroup(...buttons) {
  const group = document.createElement("div");
  group.className = "table-actions";
  group.append(...buttons);
  return group;
}

function tableRow(labels, values) {
  const row = document.createElement("tr");
  row.setAttribute("role", "row");
  values.forEach((value, index) => {
    const cell = row.insertCell();
    cell.setAttribute("role", "cell");
    cell.dataset.label = labels[index];
    cell.append(value);
  });
  return row;
}

function pill(text, tone) {
  const label = document.createElement("span");
  label.className = `record-status ${tone}`;
  label.textContent = text;
  return label;
}

function displayDate(value) {
  if (!value) return "—";
  const date = document.createElement("time");
  date.dateTime = value;
  date.textContent = calendarDate(value);
  return date;
}

function fillSelect(select, placeholder, options) {
  const selected = select.value;
  select.replaceChildren(new Option(placeholder, ""), ...options.map(([value, label]) => new Option(label, value)));
  if (options.some(([value]) => String(value) === selected)) select.value = selected;
}

function roleOptions(roles) {
  return roles.map((role) => [role.rol_id, role.rol_adi]);
}

function renderStaff(staff, filtered) {
  const table = document.querySelector("#staff-table");
  const labels = [...table.querySelectorAll("th")].map((heading) => heading.textContent);
  const rows = staff.map((person) => {
    const name = fullName(person);
    const id = person.kisi_id;
    const actions = actionsGroup(
      textButton("Uzmanlıklar", `${name} — Uzmanlıklar`, () => openSkills(person), "notes-action"),
      textButton("Çalışma saatleri", `${name} — Çalışma saatleri`, () => openWeek(person), "notes-action"),
      textButton("Düzenle", `${name} — Düzenle`, () => openStaffEditor(id)),
      textButton("Sil", `${name} — Sil`, () => {
        showMessage(staffSuccess);
        openConfirmation({
          path: personPath(id),
          title: "Personel silinsin mi?",
          description: `${name} ve personele bağlı uzmanlık ve çalışma saati kayıtları kalıcı olarak silinecek.`,
          onSuccess: () => {
            showMessage(staffSuccess, `${name} silindi.`);
            staffSearch.run();
            staffSearch.input.focus();
          },
        });
      }, "remove-action"),
    );
    const row = tableRow(labels, [
      String(id), name, person.telefon, person.rol_adi, displayDate(person.ise_baslama_tarihi),
      displayDate(person.isten_ayrilma_tarihi), pill(staffStatuses[person.calisma_durumu], person.calisma_durumu), actions,
    ]);
    row.dataset.staffId = id;
    return row;
  });
  table.tBodies[0].replaceChildren(...rows);
  table.hidden = !rows.length;
  document.querySelector("#staff-count").textContent = `${countFormat.format(rows.length)} personel`;
  showMessage(document.querySelector("#staff-empty"), rows.length ? "" : (
    filtered ? "Arama ve filtrelerle eşleşen personel bulunamadı." : "Henüz personel kaydı yok."
  ));
}

const staffSearch = createSearch(staffFilterForm, {
  path: () => staffBase,
  filters: () => [...new FormData(staffFilterForm)].filter(([name]) => name !== "q"),
  loading: document.querySelector("#staff-loading"),
  error: document.querySelector("#staff-error"),
  render: renderStaff,
});
staffSearch.input.addEventListener("input", () => showMessage(staffSuccess));
staffFilterForm.addEventListener("change", (event) => {
  if (event.target.matches("select")) {
    showMessage(staffSuccess);
    staffSearch.run();
  }
});

// Abandon a panel's pending read when it closes or a newer read starts.
const panelReads = new Map();
function cancelPanelRead(panel) {
  panelReads.get(panel)?.abort();
  panelReads.delete(panel);
}

async function readPanel(panel, busy, error, read, render, onError = () => {}) {
  cancelPanelRead(panel);
  const controller = new AbortController();
  panelReads.set(panel, controller);
  busy.hidden = false;
  showMessage(error);
  try {
    const result = await read(controller);
    if (panelReads.get(panel) === controller) render(result);
  } catch (failure) {
    if (panelReads.get(panel) === controller) {
      showMessage(error, failure.message);
      onError();
    }
  } finally {
    if (panelReads.get(panel) === controller) {
      panelReads.delete(panel);
      busy.hidden = true;
    }
  }
}

function openStaffEditor(id = null) {
  staffBeingEdited = null;
  staffForm.reset();
  showMessage(staffSuccess);
  const fields = staffForm.querySelector(".editor-fields");
  const submit = staffForm.querySelector("[type=submit]");
  fields.hidden = true;
  submit.disabled = true;
  document.querySelector("#staff-editor-title").textContent = id === null ? "Yeni personel" : "Personeli düzenle";
  document.querySelector("#staff-departure-field").hidden = id === null;
  staffEditor.showModal();
  readPanel(staffEditor, document.querySelector("#staff-editor-loading"), staffForm.querySelector(".form-error"),
    (controller) => Promise.all([
      requestJson(rolesPath, { controller }),
      id === null ? null : requestJson(personPath(id), { controller }),
    ]),
    ([roles, person]) => {
      fillSelect(staffForm.elements.rol_id, "Rol seçin", roleOptions(roles));
      for (const field of staffForm.elements) {
        if (field.name) field.value = person?.[field.name] ?? "";
      }
      clearDeparture.hidden = !departureDate.value;
      staffBeingEdited = person;
      fields.hidden = false;
      submit.disabled = !roles.length;
      if (roles.length) staffForm.elements.ad.focus();
      else formError(staffForm, "Önce Personel rolleri bölümünden bir rol ekleyin.");
    });
}

document.querySelector("#staff-add").addEventListener("click", () => openStaffEditor());
departureDate.addEventListener("input", () => { clearDeparture.hidden = !departureDate.value; });
clearDeparture.addEventListener("click", () => {
  departureDate.value = "";
  clearDeparture.hidden = true;
  formError(staffForm, "");
  departureDate.focus();
});
staffForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (staffForm.querySelector("[type=submit]").disabled) return;
  const person = staffBeingEdited;
  const { isten_ayrilma_tarihi: departure, ...body } = Object.fromEntries(new FormData(staffForm));
  body.rol_id = body.rol_id === "" ? null : Number(body.rol_id);
  const path = person ? personPath(person.kisi_id) : staffBase;
  const request = () => requestJson(path, { method: person ? "PUT" : "POST", body });
  const refreshStaff = (updated) => {
    staffEditor.close();
    if (!person) {
      staffFilterForm.reset();
    }
    showMessage(staffSuccess, `${fullName(updated)} ${person ? "güncellendi" : "eklendi"}.`);
    staffSearch.run();
    staffSearch.input.focus();
  };

  if (person && (departure || null) !== person.isten_ayrilma_tarihi) {
    body.isten_ayrilma_tarihi = departure || null;
    const name = `${body.ad.trim()} ${body.soyad.trim()}`.trim() || fullName(person);
    openConfirmation({
      title: departure ? "İşten ayrılma tarihi kaydedilsin mi?" : "İşten ayrılma kaydı geri alınsın mı?",
      description: departure
        ? `${name}, ${calendarDate(departure)} tarihli ayrılma kaydıyla “Ayrıldı” olarak gösterilecek. Personel kaydı ve geçmiş işlemler korunacak.`
        : `${name} için ayrılma tarihi kaldırılacak. Çalışma durumu işe başlama tarihine göre güncellenecek.`,
      label: departure ? "Ayrılma tarihini kaydet" : "Ayrılma kaydını geri al",
      request,
      onSuccess: refreshStaff,
    });
  } else {
    save(staffForm, request, refreshStaff);
  }
});

function directoryItem(label, actions, status) {
  const row = document.createElement("li");
  const name = document.createElement("strong");
  name.textContent = label;
  const details = document.createElement("div");
  details.className = "directory-item-details";
  details.append(name);
  if (status) details.append(status);
  row.append(details, actions);
  return row;
}

function loadRoles() {
  const retry = document.querySelector("#roles-retry");
  retry.hidden = true;
  readPanel(staffView, document.querySelector("#roles-loading"), document.querySelector("#roles-error"),
    (controller) => requestJson(rolesPath, { controller }),
    (roles) => {
      const selected = staffRoleFilter.value;
      fillSelect(staffRoleFilter, "Tüm roller", roleOptions(roles));
      if (selected !== staffRoleFilter.value) staffSearch.run();
      const items = roles.map((role) => {
        const path = `${rolesPath}/${role.rol_id}`;
        const actions = actionsGroup(
          textButton("Düzenle", `${role.rol_adi} — Rolü düzenle`, () => openRoleEditor(role)),
          textButton("Sil", `${role.rol_adi} — Rolü sil`, () => {
            showMessage(rolesSuccess);
            openConfirmation({
              path,
              title: "Personel rolü silinsin mi?",
              description: `“${role.rol_adi}” rolü kalıcı olarak silinecek.`,
              onSuccess: () => {
                showMessage(rolesSuccess, `“${role.rol_adi}” rolü silindi.`);
                loadRoles();
                document.querySelector("#role-add").focus();
              },
            });
          }, "remove-action"),
        );
        const item = directoryItem(role.rol_adi, actions);
        item.dataset.roleId = role.rol_id;
        return item;
      });
      document.querySelector("#roles-list").replaceChildren(...items);
      showMessage(document.querySelector("#roles-empty"), items.length ? "" : "Henüz personel rolü yok.");
    }, () => { retry.hidden = false; });
}

function openRoleEditor(role = null) {
  roleBeingEdited = role;
  showMessage(rolesSuccess);
  formError(roleForm, "");
  document.querySelector("#role-editor-title").textContent = role ? "Personel rolünü düzenle" : "Yeni personel rolü";
  roleForm.elements.rol_adi.value = role?.rol_adi ?? "";
  roleEditor.showModal();
}

document.querySelector("#roles-retry").addEventListener("click", loadRoles);
document.querySelector("#role-add").addEventListener("click", () => openRoleEditor());
roleForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const role = roleBeingEdited;
  const path = role ? `${rolesPath}/${role.rol_id}` : rolesPath;
  const body = Object.fromEntries(new FormData(roleForm));
  save(roleForm, () => requestJson(path, { method: role ? "PUT" : "POST", body }), (updated) => {
    roleEditor.close();
    showMessage(rolesSuccess, `“${updated.rol_adi}” rolü ${role ? "güncellendi" : "eklendi"}.`);
    loadRoles();
    if (role) staffSearch.run();
    document.querySelector("#role-add").focus();
  });
});

function openSkills(person) {
  skillsStaff = person;
  document.querySelector("#staff-skills-name").textContent = fullName(person);
  document.querySelector("#staff-skills-list").replaceChildren();
  showMessage(document.querySelector("#staff-skills-empty"));
  showMessage(skillsSuccess);
  formError(skillForm, "");
  skillForm.hidden = true;
  fillSelect(skillForm.elements.hizmet_id, "Hizmet seçin", []);
  skillsDialog.showModal();
  loadSkills(true);
}

function loadSkills(includeServices = false) {
  const personId = skillsStaff.kisi_id;
  const path = skillsPath(personId);
  readPanel(skillsDialog, document.querySelector("#staff-skills-loading"), document.querySelector("#staff-skills-error"),
    (controller) => Promise.all([
      requestJson(path, { controller }),
      includeServices ? requestJson(`${staffBase}/uzmanlik-hizmetleri`, { controller }) : null,
    ]),
    ([skills, services]) => {
      if (services) {
        fillSelect(skillForm.elements.hizmet_id, "Hizmet seçin", services.map((service) => [
          service.hizmet_id, service.aktif_mi ? service.hizmet_adi : `${service.hizmet_adi} (pasif)`,
        ]));
        skillForm.hidden = !services.length;
      }
      const items = skills.map((skill) => {
        const actions = actionsGroup(textButton("Kaldır", `${skill.hizmet_adi} — Uzmanlığı kaldır`, () => {
          if (skillForm.dataset.busy) return;
          showMessage(skillsSuccess);
          openConfirmation({
            path: `${path}/${skill.hizmet_id}`,
            title: "Uzmanlık kaldırılsın mı?",
            description: `“${skill.hizmet_adi}”, ${fullName(skillsStaff)} için uzmanlık listesinden kaldırılacak.`,
            label: "Uzmanlığı kaldır",
            refreshRelated: () => refreshStaffDialog(skillsDialog, skillsStaff, personId, () => loadSkills(true)),
            onSuccess: () => {
              showMessage(skillsSuccess, "Uzmanlık kaldırıldı.");
              loadSkills();
              skillForm.elements.hizmet_id.focus();
            },
          });
        }, "remove-action"));
        const item = directoryItem(skill.hizmet_adi, actions,
          pill(skill.aktif_mi ? "Aktif" : "Pasif", skill.aktif_mi ? "calisiyor" : "neutral"));
        item.dataset.skillId = skill.hizmet_id;
        return item;
      });
      document.querySelector("#staff-skills-list").replaceChildren(...items);
      showMessage(document.querySelector("#staff-skills-empty"), items.length ? "" : "Bu personele ait uzmanlık kaydı yok.");
      if (services && !services.length) showMessage(document.querySelector("#staff-skills-error"), "Seçilebilecek hizmet kaydı yok.");
    });
}

skillForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (skillForm.dataset.busy) return;
  const selected = skillForm.elements.hizmet_id.value;
  const body = { hizmet_id: selected === "" ? null : Number(selected) };
  const personId = skillsStaff.kisi_id;
  save(skillForm, () => requestJson(skillsPath(personId), { method: "POST", body }), (skill) => {
    skillForm.reset();
    showMessage(skillsSuccess, `“${skill.hizmet_adi}” uzmanlığı eklendi.`);
    loadSkills();
    skillForm.elements.hizmet_id.focus();
  }, () => refreshStaffDialog(skillsDialog, skillsStaff, personId, () => loadSkills(true)));
});

function refreshStaffDialog(dialog, person, id, refresh) {
  if (dialog.open && person.kisi_id === id) refresh();
}

function openWeek(person) {
  weekStaff = person;
  document.querySelector("#staff-week-name").textContent = fullName(person);
  document.querySelector("#staff-week-table").hidden = true;
  showMessage(weekSuccess);
  weekDialog.showModal();
  loadWeek();
}

function readableHour(value) {
  return value ? value.replace(/^(\d{2}:\d{2}):00$/, "$1") : "—";
}

function loadWeek() {
  const personId = weekStaff.kisi_id;
  const path = hoursPath(personId);
  readPanel(weekDialog, document.querySelector("#staff-week-loading"), document.querySelector("#staff-week-error"),
    (controller) => requestJson(path, { controller }),
    (hours) => {
      const table = document.querySelector("#staff-week-table");
      const labels = [...table.querySelectorAll("th")].map((heading) => heading.textContent);
      const byDay = new Map(hours.map((range) => [range.haftanin_gunu, range]));
      table.tBodies[0].replaceChildren(...weekdays.map((name, index) => {
        const day = index + 1;
        const range = byDay.get(day);
        const edit = range ? "Düzenle" : "Ekle";
        const actions = actionsGroup(textButton(edit, `${name} — ${edit}`, () => openHoursEditor(day, range)));
        if (range) actions.append(textButton("Sil", `${name} — Çalışma saatini sil`, () => {
          showMessage(weekSuccess);
          openConfirmation({
            path: `${path}/${day}`,
            title: "Çalışma saati silinsin mi?",
            description: `${fullName(weekStaff)} için ${name.toLocaleLowerCase("tr")} gününün çalışma aralığı kaldırılacak.`,
            refreshRelated: () => refreshStaffDialog(weekDialog, weekStaff, personId, loadWeek),
            onSuccess: () => {
              showMessage(weekSuccess, `${name} gününün çalışma saati silindi.`);
              loadWeek();
            },
          });
        }, "remove-action"));
        const row = tableRow(labels, [
          name, readableHour(range?.baslangic_saati), readableHour(range?.bitis_saati),
          range ? pill("Çalışma günü", "calisiyor") : pill("Çalışılmıyor", "neutral"),
          actions,
        ]);
        row.dataset.day = day;
        return row;
      }));
      table.hidden = false;
    });
}

function openHoursEditor(day, range) {
  hoursBeingEdited = { day, range };
  showMessage(weekSuccess);
  formError(hoursForm, "");
  document.querySelector("#hours-editor-title").textContent = range ? "Çalışma saatini düzenle" : "Çalışma saati ekle";
  document.querySelector("#hours-editor-day").textContent = `${fullName(weekStaff)} · ${weekdays[day - 1]}`;
  for (const name of ["baslangic_saati", "bitis_saati"]) {
    hoursForm.elements[name].value = range ? readableHour(range[name]) : "";
  }
  hoursEditor.showModal();
}

hoursForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const { day, range } = hoursBeingEdited;
  const personId = weekStaff.kisi_id;
  const base = hoursPath(personId);
  const path = range ? `${base}/${day}` : base;
  const body = Object.fromEntries(new FormData(hoursForm));
  for (const field of Object.keys(body)) body[field] = body[field].trim();
  if (!range) body.haftanin_gunu = day;
  save(hoursForm, () => requestJson(path, { method: range ? "PUT" : "POST", body }), () => {
    hoursEditor.close();
    showMessage(weekSuccess, `${weekdays[day - 1]} gününün çalışma saati ${range ? "güncellendi" : "eklendi"}.`);
    loadWeek();
  }, () => refreshStaffDialog(weekDialog, weekStaff, personId, loadWeek));
});

const servicesView = document.querySelector("#services-view");
const servicesFilterForm = document.querySelector("#services-search");
const serviceCategoryFilter = servicesFilterForm.elements.kategori_id;
const serviceForm = document.querySelector("#service-form");
const serviceEditor = serviceForm.closest("dialog");
const serviceCategoryForm = document.querySelector("#service-category-form");
const serviceCategoryEditor = serviceCategoryForm.closest("dialog");
const servicesSuccess = document.querySelector("#services-success");
const serviceCategoriesSuccess = document.querySelector("#service-categories-success");
const servicesBase = "/api/hizmetler";
const serviceCategoriesBase = "/api/hizmet-kategorileri";
let serviceBeingEdited = null;
let serviceCategoryBeingEdited = null;

function serviceCategoriesOptions(categories) {
  return categories.map(({ kategori_id, kategori_adi }) => [kategori_id, kategori_adi]);
}

function renderServices(services, filtered) {
  const table = document.querySelector("#services-table");
  const labels = [...table.querySelectorAll("th")].map((heading) => heading.textContent);
  const rows = services.map((service) => {
    const { hizmet_id: id, hizmet_adi: name, aktif_mi: active } = service;
    const actions = actionsGroup(
      textButton("Düzenle", `${name} — Düzenle`, () => openServiceEditor(id)),
      textButton(active ? "Pasife al" : "Aktifleştir", `${name} — ${active ? "Pasife al" : "Aktifleştir"}`,
        () => confirmServiceStatus(service), "notes-action"),
      textButton("Sil", `${name} — Sil`, () => {
        showMessage(servicesSuccess);
        openConfirmation({
          path: `${servicesBase}/${id}`,
          title: "Hizmet silinsin mi?",
          description: `“${name}” kalıcı olarak silinecek. Bu hizmete bağlı personel uzmanlıkları da kaldırılacak.`,
          onSuccess: () => {
            showMessage(servicesSuccess, `“${name}” silindi.`);
            servicesSearch.run();
            servicesSearch.input.focus();
          },
        });
      }, "remove-action"),
    );
    const row = tableRow(labels, [
      String(id), name, service.kategori_adi, `${moneyFormat.format(service.fiyat)}\u00a0₺`,
      `${countFormat.format(service.sure_dakika)} dk`, pill(active ? "Aktif" : "Pasif", active ? "is-active" : "is-inactive"),
      actions,
    ]);
    row.dataset.serviceId = id;
    return row;
  });
  table.tBodies[0].replaceChildren(...rows);
  table.hidden = !rows.length;
  document.querySelector("#services-count").textContent = `${countFormat.format(rows.length)} hizmet`;
  showMessage(document.querySelector("#services-empty"), rows.length ? "" : (
    filtered ? "Arama ve filtrelerle eşleşen hizmet bulunamadı." : "Henüz hizmet kaydı yok."
  ));
}

const servicesSearch = createSearch(servicesFilterForm, {
  path: () => !servicesView.hidden && servicesBase,
  filters: () => [...new FormData(servicesFilterForm)].filter(([name]) => name !== "q"),
  loading: document.querySelector("#services-loading"),
  error: document.querySelector("#services-error"),
  render: renderServices,
});

servicesSearch.input.addEventListener("input", () => showMessage(servicesSuccess));
servicesFilterForm.addEventListener("change", (event) => {
  if (event.target.matches("select")) {
    showMessage(servicesSuccess);
    servicesSearch.run();
  }
});

function loadServiceCategoryOptions() {
  if (servicesView.hidden) return;
  const retry = document.querySelector("#service-options-retry");
  retry.hidden = true;
  readPanel(servicesView, document.querySelector("#service-options-loading"), document.querySelector("#service-options-error"),
    (controller) => requestJson(serviceCategoriesBase, { controller }),
    (categories) => {
      const previous = serviceCategoryFilter.value;
      fillSelect(serviceCategoryFilter, "Tüm kategoriler", serviceCategoriesOptions(categories));
      if (previous !== serviceCategoryFilter.value) servicesSearch.run();
    }, () => { retry.hidden = false; });
}

function openServiceEditor(id = null) {
  serviceBeingEdited = id;
  serviceForm.reset();
  showMessage(servicesSuccess);
  const fields = serviceForm.querySelector(".editor-fields");
  const submit = serviceForm.querySelector("[type=submit]");
  fields.hidden = true;
  submit.disabled = true;
  document.querySelector("#service-editor-title").textContent = id === null ? "Yeni hizmet" : "Hizmeti düzenle";
  document.querySelector("#service-editor-hint").hidden = id === null;
  serviceEditor.showModal();
  readPanel(serviceEditor, document.querySelector("#service-editor-loading"), serviceForm.querySelector(".form-error"),
    (controller) => Promise.all([
      requestJson(serviceCategoriesBase, { controller }),
      id === null ? null : requestJson(`${servicesBase}/${id}`, { controller }),
    ]),
    ([categories, service]) => {
      fillSelect(serviceForm.elements.kategori_id, "Kategori seçin", serviceCategoriesOptions(categories));
      serviceForm.elements.hizmet_adi.value = service?.hizmet_adi ?? "";
      serviceForm.elements.kategori_id.value = service?.kategori_id ?? "";
      serviceForm.elements.fiyat.value = service?.fiyat.replace(".", ",") ?? "";
      serviceForm.elements.sure_dakika.value = service?.sure_dakika ?? "";
      fields.hidden = false;
      submit.disabled = !categories.length;
      if (categories.length) serviceForm.elements.hizmet_adi.focus();
      else formError(serviceForm, "Önce Hizmet kategorileri bölümünden bir kategori ekleyin.");
    });
}

document.querySelector("#service-add").addEventListener("click", () => openServiceEditor());
document.querySelector("#service-options-retry").addEventListener("click", loadServiceCategoryOptions);
serviceForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (serviceForm.querySelector("[type=submit]").disabled) return;
  const id = serviceBeingEdited;
  const { hizmet_adi, kategori_id, fiyat, sure_dakika } = Object.fromEntries(new FormData(serviceForm));
  const body = {
    hizmet_adi, kategori_id: kategori_id === "" ? null : Number(kategori_id),
    fiyat: fiyat.trim().replace(",", "."), sure_dakika: sure_dakika === "" ? null : Number(sure_dakika),
  };
  const path = id === null ? servicesBase : `${servicesBase}/${id}`;
  save(serviceForm, () => requestJson(path, { method: id === null ? "POST" : "PUT", body }), (service) => {
    serviceEditor.close();
    if (id === null) servicesFilterForm.reset();
    showMessage(servicesSuccess, `“${service.hizmet_adi}” ${id === null ? "eklendi" : "güncellendi"}.`);
    servicesSearch.run();
    servicesSearch.input.focus();
  });
});

function confirmServiceStatus(service) {
  const path = `${servicesBase}/${service.hizmet_id}`;
  const active = !service.aktif_mi;
  const name = service.hizmet_adi;
  showMessage(servicesSuccess);
  openConfirmation({
    title: active ? "Hizmet aktifleştirilsin mi?" : "Hizmet pasife alınsın mı?",
    description: active
      ? `“${name}” artık yeni randevular için seçilebilecek.`
      : `“${name}” yeni randevular için seçilemeyecek. Mevcut randevular bu değişiklikten etkilenmeyecek.`,
    label: active ? "Aktifleştir" : "Pasife al",
    request: async () => {
      // PUT requires the other service fields. Get the current values before changing its status.
      const { hizmet_adi, kategori_id, fiyat, sure_dakika } = await requestJson(path);
      return requestJson(path, { method: "PUT", body: { hizmet_adi, kategori_id, fiyat, sure_dakika, aktif_mi: active } });
    },
    onSuccess: (updated) => {
      showMessage(servicesSuccess, `“${updated.hizmet_adi}” ${updated.aktif_mi ? "aktifleştirildi" : "pasife alındı"}.`);
      servicesSearch.run();
      servicesSearch.input.focus();
    },
  });
}

function renderServiceCategories(categories, filtered) {
  const items = categories.map((category) => {
    const { kategori_id: id, kategori_adi: name } = category;
    const actions = actionsGroup(
      textButton("Düzenle", `${name} — Kategoriyi düzenle`, () => openServiceCategoryEditor(category)),
      textButton("Sil", `${name} — Kategoriyi sil`, () => {
        showMessage(serviceCategoriesSuccess);
        openConfirmation({
          path: `${serviceCategoriesBase}/${id}`,
          title: "Hizmet kategorisi silinsin mi?",
          description: `“${name}” kategorisi kalıcı olarak silinecek.`,
          onSuccess: () => {
            showMessage(serviceCategoriesSuccess, `“${name}” kategorisi silindi.`);
            loadServiceCategoryOptions();
            serviceCategoriesSearch.run();
            serviceCategoriesSearch.input.focus();
          },
        });
      }, "remove-action"),
    );
    const item = directoryItem(name, actions);
    item.dataset.categoryId = id;
    return item;
  });
  document.querySelector("#service-categories-list").replaceChildren(...items);
  showMessage(document.querySelector("#service-categories-empty"), items.length ? "" : (
    filtered ? "Aramanızla eşleşen hizmet kategorisi bulunamadı." : "Henüz hizmet kategorisi yok."
  ));
}

const serviceCategoriesSearch = createSearch(document.querySelector("#service-categories-search"), {
  path: () => !servicesView.hidden && serviceCategoriesBase,
  loading: document.querySelector("#service-categories-loading"),
  error: document.querySelector("#service-categories-error"),
  render: renderServiceCategories,
});
serviceCategoriesSearch.input.addEventListener("input", () => showMessage(serviceCategoriesSuccess));

function openServiceCategoryEditor(category = null) {
  serviceCategoryBeingEdited = category?.kategori_id ?? null;
  showMessage(serviceCategoriesSuccess);
  formError(serviceCategoryForm, "");
  const title = document.querySelector("#service-category-editor-title");
  title.textContent = category ? "Hizmet kategorisini düzenle" : "Yeni hizmet kategorisi";
  serviceCategoryForm.elements.kategori_adi.value = category?.kategori_adi ?? "";
  serviceCategoryEditor.showModal();
}

document.querySelector("#service-category-add").addEventListener("click", () => openServiceCategoryEditor());
serviceCategoryForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const id = serviceCategoryBeingEdited;
  const path = id === null ? serviceCategoriesBase : `${serviceCategoriesBase}/${id}`;
  const body = Object.fromEntries(new FormData(serviceCategoryForm));
  save(serviceCategoryForm, () => requestJson(path, { method: id === null ? "POST" : "PUT", body }), (category) => {
    serviceCategoryEditor.close();
    if (id === null) serviceCategoriesSearch.input.value = "";
    showMessage(serviceCategoriesSuccess, `“${category.kategori_adi}” kategorisi ${id === null ? "eklendi" : "güncellendi"}.`);
    loadServiceCategoryOptions();
    serviceCategoriesSearch.run();
    if (id !== null) servicesSearch.run();
    serviceCategoriesSearch.input.focus();
  });
});

const bookingView = document.querySelector("#booking-view");
const bookingFilterForm = document.querySelector("#booking-search");
const bookingTable = document.querySelector("#booking-table");
const bookingSuccess = document.querySelector("#booking-success");
const bookingForm = document.querySelector("#booking-form");
const bookingEditor = bookingForm.closest("dialog");
const bookingDetails = document.querySelector("#booking-detail");
const bookingTimeForm = document.querySelector("#booking-time-form");
const bookingTimeEditor = bookingTimeForm.closest("dialog");
const bookingServices = bookingForm.querySelector(".booking-services");
const bookingBase = "/api/randevular";
const bookingPaymentLabels = { odendi: "Ödendi", odeme_bekliyor: "Ödeme bekliyor", uygulanamaz: "Uygulanamaz" };
const istanbulClock = new Intl.DateTimeFormat("sv-SE", {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  fractionalSecondDigits: 3, hourCycle: "h23", timeZone: "Europe/Istanbul",
});
const appointmentPath = (id) => `${bookingBase}/${id}`;
const formatMoney = (amount) => `${moneyFormat.format(amount)}\u00a0₺`;
const appointmentMinutes = (minutes) => `${countFormat.format(minutes)} dk`;
const bookingClockTime = (timestamp) => timestamp.slice(11, 19).replace(/:00$/, "");
const bookingLocalEpoch = (timestamp) => Date.parse(`${timestamp}Z`);
let bookingTimeId = null;
let bookingServiceOptions = [];
const selectedBookingServices = new Set();

function istanbulLocalEpoch() {
  const parts = Object.fromEntries(istanbulClock.formatToParts(new Date()).map(({ type, value }) => [type, value]));
  return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second, +parts.fractionalSecond);
}

function bookingTimeElement(timestamp) {
  const time = document.createElement("time");
  time.dateTime = timestamp;
  time.textContent = bookingClockTime(timestamp);
  return time;
}

function localDateTimeText(timestamp) {
  return `${calendarDate(timestamp)} · ${bookingClockTime(timestamp)}`;
}

function stackedText(main, secondary, className = "booking-secondary") {
  const stack = document.createElement("div");
  stack.className = "booking-stack";
  const detail = document.createElement("span");
  detail.className = className;
  detail.append(secondary);
  stack.append(main, detail);
  return stack;
}

function bookingStatus(appointment) {
  const status = document.createElement("span");
  status.className = `status ${statusClasses[appointment.durum_id] ?? ""}`;
  status.textContent = appointment.durum_adi;
  return status;
}

function updateBookingTiming() {
  const now = istanbulLocalEpoch();
  for (const row of bookingTable.querySelectorAll("[data-booking-start]")) {
    const starts = bookingLocalEpoch(row.dataset.bookingStart);
    const complete = row.querySelector("[data-booking-complete]");
    const pending = now < starts;
    complete.disabled = pending;
    complete.title = pending ? "Başlangıç saati geldiğinde tamamlanabilir." : "";
    if (pending) complete.setAttribute("aria-describedby", "booking-too-early");
    else complete.removeAttribute("aria-describedby");
    row.querySelector(".booking-overdue").hidden = now <= starts;
  }
}

function renderBookings(appointments, filtered) {
  const labels = [...bookingTable.querySelectorAll("th")].map((heading) => heading.textContent);
  const rows = appointments.map((appointment) => {
    const id = appointment.randevu_id;
    const name = fullName(appointment.musteri);
    const status = bookingStatus(appointment);
    const actions = actionsGroup(textButton("Detaylar", `Randevu ${id} — Detaylar`, () => openBookingDetails(id), "notes-action"));
    if (appointment.durum_id === 1) {
      const complete = textButton("Tamamla", `Randevu ${id} — Tamamla`, () => confirmBookingStatus(appointment, true));
      complete.dataset.bookingComplete = "";
      actions.append(
        textButton("Tarih ve saat", `Randevu ${id} — Tarih ve saat`, () => openBookingTime(id)),
        complete,
        textButton("İptal et", `Randevu ${id} — İptal et`, () => confirmBookingStatus(appointment, false), "remove-action"),
      );
    }
    const dateAndTime = stackedText(displayDate(appointment.baslangic_zamani.slice(0, 10)), "");
    const times = dateAndTime.lastElementChild;
    times.append(bookingTimeElement(appointment.baslangic_zamani), " – ", bookingTimeElement(appointment.bitis_zamani));
    const info = appointment.durum_id === 1
      ? stackedText(status, "Başlangıç saati geçti", "booking-overdue")
      : status;
    const row = tableRow(labels, [
      String(id), name, fullName(appointment.personel), appointment.hizmetler.map((service) => service.hizmet_adi).join(", "),
      dateAndTime, stackedText(formatMoney(appointment.toplam_tutar), appointmentMinutes(appointment.toplam_sure)),
      info, bookingPaymentLabels[appointment.odeme_durumu], actions,
    ]);
    row.dataset.bookingId = id;
    if (appointment.durum_id === 1) row.dataset.bookingStart = appointment.baslangic_zamani;
    return row;
  });
  bookingTable.tBodies[0].replaceChildren(...rows);
  updateBookingTiming();
  bookingTable.hidden = !rows.length;
  document.querySelector("#booking-count").textContent = `${countFormat.format(rows.length)} randevu`;
  showMessage(document.querySelector("#booking-empty"), rows.length ? "" : (
    filtered ? "Arama ve filtrelerle eşleşen randevu bulunamadı." : "Henüz randevu kaydı yok."
  ));
}

const bookingSearch = createSearch(bookingFilterForm, {
  path: () => !bookingView.hidden && bookingBase,
  filters: () => [...new FormData(bookingFilterForm)].filter(([name]) => name !== "q"),
  loading: document.querySelector("#booking-loading"),
  error: document.querySelector("#booking-error"),
  render: renderBookings,
});

bookingSearch.input.addEventListener("input", () => showMessage(bookingSuccess));
bookingFilterForm.addEventListener("change", (event) => {
  if (event.target.matches("select, [type=date]")) {
    showMessage(bookingSuccess);
    bookingSearch.run();
  }
});

function loadBookingFilters() {
  const retry = document.querySelector("#booking-filters-retry");
  retry.hidden = true;
  readPanel(bookingView, document.querySelector("#booking-filters-loading"), document.querySelector("#booking-filters-error"),
    (controller) => Promise.all([
      requestJson(staffBase, { controller }),
      requestJson("/api/randevu-durumlari", { controller }),
    ]),
    ([people, statuses]) => {
      fillSelect(bookingFilterForm.elements.personel_id, "Tüm personel", people.map((person) => [person.kisi_id, fullName(person)]));
      fillSelect(bookingFilterForm.elements.durum_id, "Tüm durumlar", statuses.map((status) => [status.durum_id, status.durum_adi]));
    }, () => { retry.hidden = false; });
}

function bookingInputTimestamp(form) {
  const { tarih, saat } = form.elements;
  if (!tarih.value || !saat.value) return "";
  return `${tarih.value}T${saat.value}${saat.value.length === 5 ? ":00" : ""}`;
}

function sumMoney(values) {
  const cents = values.reduce((total, amount) => {
    const [whole, fraction = ""] = amount.split(".");
    return total + BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  }, 0n);
  return formatMoney(`${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`);
}

function renderBookingEstimate() {
  const services = bookingServiceOptions.filter((service) => selectedBookingServices.has(service.hizmet_id));
  const minutes = services.reduce((total, service) => total + service.sure_dakika, 0);
  const start = bookingInputTimestamp(bookingForm);
  const localStart = bookingLocalEpoch(start);
  const end = services.length && Number.isFinite(localStart)
    ? new Date(localStart + minutes * 60_000).toISOString()
    : "";
  document.querySelector("#booking-estimate-price").textContent = services.length ? sumMoney(services.map(({ fiyat }) => fiyat)) : "—";
  document.querySelector("#booking-estimate-duration").textContent = services.length ? appointmentMinutes(minutes) : "—";
  document.querySelector("#booking-estimate-end").textContent = end ? (
    end.slice(0, 10) === start.slice(0, 10) ? bookingClockTime(end) : localDateTimeText(end)
  ) : "—";

  const weekday = new Date(`${bookingForm.elements.tarih.value}T00:00:00Z`).getUTCDay() || 7;
  for (const day of document.querySelectorAll("#booking-week [data-weekday]")) {
    day.classList.toggle("booking-day-selected", Number(day.dataset.weekday) === weekday && Boolean(bookingForm.elements.tarih.value));
  }
}

function detailFact(label, value) {
  const item = document.createElement("div");
  const term = document.createElement("dt");
  const detail = document.createElement("dd");
  term.textContent = label;
  detail.append(value);
  item.append(term, detail);
  return item;
}

function renderBookingStaff(services, hours) {
  bookingServiceOptions = services;
  const permitted = new Set(services.map(({ hizmet_id }) => hizmet_id));
  for (const id of selectedBookingServices) {
    if (!permitted.has(id)) selectedBookingServices.delete(id);
  }
  const options = services.map((service) => {
    const label = document.createElement("label");
    label.className = "booking-service-option";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.name = "hizmet_idleri";
    box.value = service.hizmet_id;
    box.checked = selectedBookingServices.has(service.hizmet_id);
    label.append(box, stackedText(service.hizmet_adi,
      `${formatMoney(service.fiyat)} · ${appointmentMinutes(service.sure_dakika)}`));
    return label;
  });
  document.querySelector("#booking-services-list").replaceChildren(...options);
  showMessage(document.querySelector("#booking-services-hint"), options.length ? "" : "Bu personelin aktif hizmet uzmanlığı bulunmuyor.");
  const byDay = new Map(hours.map((range) => [range.haftanin_gunu, range]));
  document.querySelector("#booking-week").replaceChildren(...weekdays.map((name, index) => {
    const day = index + 1;
    const range = byDay.get(day);
    const item = detailFact(name, range
      ? `${readableHour(range.baslangic_saati)} – ${readableHour(range.bitis_saati)}`
      : "Çalışılmıyor");
    item.dataset.weekday = day;
    return item;
  }));
  showMessage(document.querySelector("#booking-week-hint"));
  renderBookingEstimate();
}

function loadBookingStaff() {
  const staffId = bookingForm.elements.personel_id.value;
  const submit = bookingForm.querySelector("[type=submit]");
  const busy = document.querySelector("#booking-services-loading");
  const retry = document.querySelector("#booking-services-retry");
  const error = document.querySelector("#booking-services-error");
  const weekHint = document.querySelector("#booking-week-hint");
  cancelPanelRead(bookingServices);
  busy.hidden = true;
  retry.hidden = true;
  showMessage(error);
  bookingServiceOptions = [];
  document.querySelector("#booking-services-list").replaceChildren();
  document.querySelector("#booking-week").replaceChildren();
  showMessage(document.querySelector("#booking-services-hint"), staffId ? "" : "Hizmetleri görmek için bir personel seçin.");
  showMessage(weekHint, staffId ? "Çalışma programı yükleniyor…" : "Programı görmek için bir personel seçin.");
  renderBookingEstimate();
  submit.disabled = Boolean(staffId);
  if (!staffId) {
    selectedBookingServices.clear();
    return;
  }
  readPanel(bookingServices, busy, error,
    (controller) => Promise.all([
      requestJson(`${skillsPath(staffId)}?aktif_mi=true`, { controller }),
      requestJson(hoursPath(staffId), { controller }),
      requestJson(`${servicesBase}?aktif_mi=true`, { controller }),
    ]),
    ([skills, hours, services]) => {
      const skillIds = new Set(skills.map(({ hizmet_id }) => hizmet_id));
      renderBookingStaff(services.filter(({ hizmet_id }) => skillIds.has(hizmet_id)), hours);
      submit.disabled = false;
    }, () => {
      showMessage(weekHint, "Çalışma programı yüklenemedi.");
      retry.hidden = false;
    });
}

function openBookingEditor() {
  bookingForm.reset();
  selectedBookingServices.clear();
  loadBookingStaff();
  showMessage(bookingSuccess);
  const fields = bookingForm.querySelector(".booking-editor-grid");
  const submit = bookingForm.querySelector("[type=submit]");
  fields.hidden = true;
  submit.disabled = true;
  bookingEditor.showModal();
  readPanel(bookingEditor, document.querySelector("#booking-editor-loading"), bookingForm.querySelector(".form-error"),
    (controller) => Promise.all([
      requestJson(baseCustomers, { controller }),
      requestJson(`${staffBase}?durum=calisiyor`, { controller }),
    ]),
    ([customers, staff]) => {
      fillSelect(bookingForm.elements.musteri_id, "Müşteri seçin", customers.map((person) => [
        person.kisi_id, `${fullName(person)} · ${person.telefon}`,
      ]));
      fillSelect(bookingForm.elements.personel_id, "Personel seçin", staff.map((person) => [person.kisi_id, fullName(person)]));
      bookingForm.elements.tarih.value = new Date(istanbulLocalEpoch()).toISOString().slice(0, 10);
      fields.hidden = false;
      submit.disabled = !customers.length || !staff.length;
      if (!customers.length || !staff.length) formError(bookingForm, "Randevu oluşturmak için bir müşteri ve çalışan personel kaydı gerekli.");
      bookingForm.elements.musteri_id.focus();
    });
}

document.querySelector("#booking-filters-retry").addEventListener("click", loadBookingFilters);
document.querySelector("#booking-services-retry").addEventListener("click", loadBookingStaff);
document.querySelector("#booking-add").addEventListener("click", openBookingEditor);
bookingEditor.addEventListener("close", () => {
  if (!bookingEditor.open) cancelPanelRead(bookingServices);
});
bookingForm.elements.personel_id.addEventListener("change", loadBookingStaff);
bookingForm.addEventListener("input", (event) => {
  const { name, value, checked } = event.target;
  if (name === "hizmet_idleri") {
    if (checked) selectedBookingServices.add(Number(value));
    else selectedBookingServices.delete(Number(value));
  }
  if (["hizmet_idleri", "tarih", "saat"].includes(name)) renderBookingEstimate();
});
bookingForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (bookingForm.querySelector("[type=submit]").disabled) return;
  const baslangic_zamani = bookingInputTimestamp(bookingForm);
  const { musteri_id, personel_id } = bookingForm.elements;
  if (!musteri_id.value || !personel_id.value || !baslangic_zamani) {
    formError(bookingForm, "Müşteri, personel, tarih ve başlangıç saatini seçin.");
    return;
  }
  const body = {
    musteri_id: Number(musteri_id.value), personel_id: Number(personel_id.value),
    baslangic_zamani, hizmet_idleri: [...selectedBookingServices],
  };
  save(bookingForm, () => requestJson(bookingBase, { method: "POST", body }), (appointment) => {
    bookingEditor.close();
    bookingFilterForm.reset();
    showMessage(bookingSuccess, `#${appointment.randevu_id} numaralı randevu oluşturuldu. ${localDateTimeText(appointment.baslangic_zamani)} – ${bookingClockTime(appointment.bitis_zamani)} · ${formatMoney(appointment.toplam_tutar)} · ${appointmentMinutes(appointment.toplam_sure)}.`);
    bookingSearch.run();
    bookingSearch.input.focus();
  });
});

function openBookingDetails(id) {
  const content = document.querySelector("#booking-detail-content");
  content.hidden = true;
  document.querySelector("#booking-detail-name").textContent = `#${id}`;
  bookingDetails.showModal();
  readPanel(bookingDetails, document.querySelector("#booking-detail-loading"), document.querySelector("#booking-detail-error"),
    (controller) => requestJson(appointmentPath(id), { controller }),
    (appointment) => {
      document.querySelector("#booking-detail-name").textContent = `#${id} · ${fullName(appointment.musteri)}`;
      document.querySelector("#booking-detail-facts").replaceChildren(
        detailFact("Müşteri", fullName(appointment.musteri)),
        detailFact("Personel", fullName(appointment.personel)),
        detailFact("Randevu durumu", bookingStatus(appointment)),
        detailFact("Ödeme durumu", bookingPaymentLabels[appointment.odeme_durumu]),
        detailFact("Tarih ve başlangıç", localDateTimeText(appointment.baslangic_zamani)),
        detailFact("Planlanan bitiş", bookingClockTime(appointment.bitis_zamani)),
        detailFact("Gerçek bitiş", appointment.gercek_bitis_zamani ? localDateTimeText(appointment.gercek_bitis_zamani) : "—"),
      );
      document.querySelector("#booking-detail-services").replaceChildren(...appointment.hizmetler.map((service) => {
        const item = document.createElement("li");
        const name = document.createElement("strong");
        name.textContent = service.hizmet_adi;
        const amount = document.createElement("span");
        amount.textContent = formatMoney(service.uygulanan_fiyat);
        item.append(stackedText(name, appointmentMinutes(service.planlanan_sure_dakika)), amount);
        return item;
      }));
      document.querySelector("#booking-detail-totals").replaceChildren(
        detailFact("Toplam süre", appointmentMinutes(appointment.toplam_sure)),
        detailFact("Toplam tutar", formatMoney(appointment.toplam_tutar)),
      );
      content.hidden = false;
    });
}

function openBookingTime(id) {
  bookingTimeId = id;
  bookingTimeForm.reset();
  showMessage(bookingSuccess);
  const fields = bookingTimeForm.querySelector(".editor-fields");
  const submit = bookingTimeForm.querySelector("[type=submit]");
  fields.hidden = true;
  submit.disabled = true;
  document.querySelector("#booking-time-name").textContent = `#${id}`;
  bookingTimeEditor.showModal();
  readPanel(bookingTimeEditor, document.querySelector("#booking-time-loading"), bookingTimeForm.querySelector(".form-error"),
    (controller) => requestJson(appointmentPath(id), { controller }),
    (appointment) => {
      document.querySelector("#booking-time-name").textContent = `#${id} · ${fullName(appointment.musteri)}`;
      if (appointment.durum_id !== 1) {
        formError(bookingTimeForm, "Tamamlanmış veya iptal edilmiş randevu değiştirilemez.");
        bookingSearch.run();
        return;
      }
      document.querySelector("#booking-time-current").textContent = `Mevcut başlangıç · ${localDateTimeText(appointment.baslangic_zamani)}`;
      bookingTimeForm.elements.tarih.value = appointment.baslangic_zamani.slice(0, 10);
      bookingTimeForm.elements.saat.value = appointment.baslangic_zamani.slice(11, 19);
      fields.hidden = false;
      submit.disabled = false;
      bookingTimeForm.elements.tarih.focus();
    });
}

bookingTimeForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (bookingTimeForm.querySelector("[type=submit]").disabled) return;
  const baslangic_zamani = bookingInputTimestamp(bookingTimeForm);
  if (!baslangic_zamani) {
    formError(bookingTimeForm, "Randevu tarihi ve başlangıç saatini seçin.");
    return;
  }
  save(bookingTimeForm, () => requestJson(`${appointmentPath(bookingTimeId)}/zaman`, {
    method: "PUT", body: { baslangic_zamani },
  }), (appointment) => {
    bookingTimeEditor.close();
    showMessage(bookingSuccess, `#${appointment.randevu_id} numaralı randevu ${localDateTimeText(appointment.baslangic_zamani)} saatine alındı.`);
    bookingSearch.run();
    bookingSearch.input.focus();
  });
});

function confirmBookingStatus(appointment, complete) {
  const id = appointment.randevu_id;
  if (complete && bookingLocalEpoch(appointment.baslangic_zamani) > istanbulLocalEpoch()) {
    updateBookingTiming();
    return;
  }
  showMessage(bookingSuccess);
  openConfirmation({
    title: complete ? "Randevu tamamlansın mı?" : "Randevu iptal edilsin mi?",
    description: complete
      ? `#${id} numaralı randevu tamamlandı durumuna geçecek ve tekrar değiştirilemeyecek.`
      : `#${id} numaralı randevu iptal edilmiş olarak saklanacak ve tekrar aktif duruma alınamayacak.`,
    label: complete ? "Randevuyu tamamla" : "Randevuyu iptal et",
    request: () => requestJson(`${appointmentPath(id)}/${complete ? "tamamla" : "iptal"}`, { method: "PATCH" }),
    onSuccess: () => {
      showMessage(bookingSuccess, `#${id} numaralı randevu ${complete ? "tamamlandı" : "iptal edildi"}.`);
      bookingSearch.run();
      bookingSearch.input.focus();
    },
  });
}

setInterval(() => {
  if (!bookingView.hidden) updateBookingTiming();
}, 1000);

const paymentsView = document.querySelector("#payments-view");
const paymentPending = document.querySelector("#payment-pending");
const pendingTable = document.querySelector("#payment-pending-table");
const paymentsSummary = document.querySelector("#payments-summary");
const paymentHistoryForm = document.querySelector("#payment-history-search");
const historyTable = document.querySelector("#payment-history-table");
const paymentSuccess = document.querySelector("#payment-success");
const paymentForm = document.querySelector("#payment-form");
const paymentEditor = paymentForm.closest("dialog");
const paymentDetails = document.querySelector("#payment-detail");
const paymentsBase = "/api/odemeler";
const pendingPaymentsPath = "/api/odeme-bekleyenler";
const paymentMethodsPath = "/api/odeme-yontemleri";
const paymentPath = (id) => `${paymentsBase}/${id}`;
let paymentTarget;

function paymentMethodOptions(methods) {
  return methods.map(({ yontem_id, yontem_adi }) => [yontem_id, yontem_adi]);
}

function paymentDateTime(timestamp) {
  return stackedText(displayDate(timestamp.slice(0, 10)), bookingTimeElement(timestamp));
}

function loadPendingPayments() {
  if (paymentsView.hidden) return;
  const retry = document.querySelector("#payment-pending-retry");
  retry.hidden = true;
  readPanel(paymentPending, document.querySelector("#payment-pending-loading"), document.querySelector("#payment-pending-error"),
    (controller) => requestJson(pendingPaymentsPath, { controller }),
    (records) => {
      const labels = [...pendingTable.querySelectorAll("th")].map((heading) => heading.textContent);
      const rows = records.map((record) => {
        const id = record.randevu_id;
        const actions = actionsGroup(textButton("Ödeme al", `Randevu ${id} — Ödeme al`,
          () => openPaymentEditor({ appointment: record }), "primary-button"));
        const row = tableRow(labels, [
          String(id), fullName(record), paymentDateTime(record.baslangic_zamani),
          formatMoney(record.toplam_tutar), actions,
        ]);
        row.dataset.pendingId = id;
        return row;
      });
      pendingTable.tBodies[0].replaceChildren(...rows);
      pendingTable.hidden = !rows.length;
      document.querySelector("#payment-pending-empty").hidden = Boolean(rows.length);
      document.querySelector("#payments-pending-count").textContent = countFormat.format(rows.length);
      document.querySelector("#payments-pending-amount").textContent = sumMoney(records.map(({ toplam_tutar }) => toplam_tutar));
      paymentsSummary.hidden = false;
    }, () => {
      pendingTable.hidden = true;
      paymentsSummary.hidden = true;
      document.querySelector("#payment-pending-empty").hidden = true;
      retry.hidden = false;
    });
}

function renderPaymentHistory(payments, filtered) {
  const labels = [...historyTable.querySelectorAll("th")].map((heading) => heading.textContent);
  const rows = payments.map((payment) => {
    const id = payment.odeme_id;
    const actions = actionsGroup(
      textButton("Detaylar", `Ödeme ${id} — Detaylar`, () => openPaymentDetails(id), "notes-action"),
      textButton("Yöntemi değiştir", `Ödeme ${id} — Yöntemi değiştir`, () => openPaymentEditor({ id })),
    );
    const row = tableRow(labels, [
      String(id), String(payment.randevu_id), fullName(payment.musteri), fullName(payment.personel),
      formatMoney(payment.tutar), payment.yontem_adi, paymentDateTime(payment.odeme_zamani), actions,
    ]);
    row.dataset.paymentId = id;
    return row;
  });
  historyTable.tBodies[0].replaceChildren(...rows);
  historyTable.hidden = !rows.length;
  document.querySelector("#payment-history-count").textContent = `${countFormat.format(rows.length)} ödeme`;
  showMessage(document.querySelector("#payment-history-empty"), rows.length ? "" : (
    filtered ? "Arama ve filtrelerle eşleşen ödeme bulunamadı." : "Henüz ödeme kaydı yok."
  ));
}

const paymentSearch = createSearch(paymentHistoryForm, {
  path: () => !paymentsView.hidden && paymentsBase,
  filters: () => [...new FormData(paymentHistoryForm)].filter(([name]) => name !== "q"),
  loading: document.querySelector("#payment-history-loading"),
  error: document.querySelector("#payment-history-error"),
  render: renderPaymentHistory,
});

paymentSearch.input.addEventListener("input", () => showMessage(paymentSuccess));
paymentHistoryForm.addEventListener("change", (event) => {
  if (event.target.matches("select, [type=date]")) {
    showMessage(paymentSuccess);
    paymentSearch.run();
  }
});

function loadPaymentMethods() {
  const retry = document.querySelector("#payment-methods-retry");
  const filter = paymentHistoryForm.elements.yontem_id;
  retry.hidden = true;
  readPanel(paymentsView, document.querySelector("#payment-methods-loading"), document.querySelector("#payment-methods-error"),
    (controller) => requestJson(paymentMethodsPath, { controller }),
    (methods) => fillSelect(filter, "Tüm yöntemler", paymentMethodOptions(methods)),
    () => { retry.hidden = false; });
}

function paymentFacts(payment) {
  return [
    detailFact("Ödeme ID", String(payment.odeme_id)),
    detailFact("Randevu ID", String(payment.randevu_id)),
    detailFact("Müşteri", fullName(payment.musteri)),
    detailFact("Personel", fullName(payment.personel)),
    detailFact("Randevu tarihi ve saati", localDateTimeText(payment.baslangic_zamani)),
    detailFact("Ödeme zamanı", localDateTimeText(payment.odeme_zamani)),
    detailFact("Tutar", formatMoney(payment.tutar)),
  ];
}

function openPaymentDetails(id) {
  const facts = document.querySelector("#payment-detail-facts");
  facts.hidden = true;
  document.querySelector("#payment-detail-name").textContent = `#${id}`;
  paymentDetails.showModal();
  readPanel(paymentDetails, document.querySelector("#payment-detail-loading"), document.querySelector("#payment-detail-error"),
    (controller) => requestJson(paymentPath(id), { controller }),
    (payment) => {
      document.querySelector("#payment-detail-name").textContent = `#${id} · ${fullName(payment.musteri)}`;
      facts.replaceChildren(...paymentFacts(payment), detailFact("Ödeme yöntemi", payment.yontem_adi));
      facts.hidden = false;
    });
}

function openPaymentEditor(target) {
  paymentTarget = target;
  paymentForm.reset();
  showMessage(paymentSuccess);
  const fields = paymentForm.querySelector(".editor-fields");
  const submit = paymentForm.querySelector("[type=submit]");
  const methodSelect = paymentForm.elements.yontem_id;
  const { id, appointment } = target;
  fields.hidden = true;
  submit.disabled = true;
  submit.textContent = appointment ? "Ödemeyi onayla" : "Yöntemi kaydet";
  document.querySelector("#payment-editor-title").textContent = appointment ? "Ödeme al" : "Ödeme yöntemini değiştir";
  paymentEditor.showModal();
  readPanel(paymentEditor, document.querySelector("#payment-editor-loading"), paymentForm.querySelector(".form-error"),
    (controller) => Promise.all([
      requestJson(paymentMethodsPath, { controller }),
      appointment ? null : requestJson(paymentPath(id), { controller }),
    ]),
    ([methods, payment]) => {
      const facts = document.querySelector("#payment-editor-facts");
      if (appointment) {
        facts.replaceChildren(
          detailFact("Randevu ID", String(appointment.randevu_id)),
          detailFact("Müşteri", fullName(appointment)),
          detailFact("Randevu tarihi ve saati", localDateTimeText(appointment.baslangic_zamani)),
          detailFact("Ödenecek tutar", formatMoney(appointment.toplam_tutar)),
        );
      } else {
        facts.replaceChildren(...paymentFacts(payment));
      }
      fillSelect(methodSelect, "Ödeme yöntemi seçin", paymentMethodOptions(methods));
      methodSelect.value = payment?.yontem_id ?? "";
      fields.hidden = false;
      submit.disabled = !methods.length;
      if (methods.length) methodSelect.focus();
      else formError(paymentForm, "Ödeme yöntemi bulunamadı.");
    });
}

document.querySelector("#payment-pending-retry").addEventListener("click", loadPendingPayments);
document.querySelector("#payment-methods-retry").addEventListener("click", loadPaymentMethods);
paymentForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (paymentForm.querySelector("[type=submit]").disabled) return;
  const select = paymentForm.elements.yontem_id;
  if (!select.value) {
    formError(paymentForm, "Ödeme yöntemini seçin.");
    select.focus();
    return;
  }
  const yontem_id = Number(select.value);
  const { appointment, id } = paymentTarget;
  if (!appointment) {
    save(paymentForm, () => requestJson(paymentPath(id), { method: "PUT", body: { yontem_id } }), (payment) => {
      paymentEditor.close();
      showMessage(paymentSuccess, `#${payment.odeme_id} numaralı ödemenin yöntemi “${payment.yontem_adi}” olarak güncellendi.`);
      paymentSearch.run();
      paymentSearch.input.focus();
    });
    return;
  }
  const { randevu_id, toplam_tutar } = appointment;
  const method = select.selectedOptions[0].textContent;
  openConfirmation({
    title: "Ödeme kaydedilsin mi?",
    description: `#${randevu_id} numaralı randevu için ${formatMoney(toplam_tutar)}, “${method}” yöntemiyle kaydedilecek.`,
    label: "Ödemeyi kaydet",
    request: async () => {
      try {
        return await requestJson(paymentsBase, { method: "POST", body: { randevu_id, yontem_id } });
      } catch (failure) {
        if (failure.status === 409) {
          loadPendingPayments();
          paymentSearch.run();
        }
        throw failure;
      }
    },
    onSuccess: (payment) => {
      paymentEditor.close();
      paymentHistoryForm.reset();
      showMessage(paymentSuccess, `#${payment.randevu_id} numaralı randevunun ${formatMoney(payment.tutar)} tutarındaki ödemesi “${payment.yontem_adi}” yöntemiyle kaydedildi.`);
      loadPendingPayments();
      paymentSearch.run();
      if (!paymentsView.hidden) {
        const heading = document.querySelector("#payments-title");
        heading.focus({ preventScroll: true });
        window.scrollTo(0, 0);
      }
    },
  });
});

const productsView = document.querySelector("#products-view");
const productsFilterForm = document.querySelector("#products-search");
const productsTable = document.querySelector("#products-table");
const productsSuccess = document.querySelector("#products-success");
const categoriesSuccess = document.querySelector("#product-categories-success");
const suppliersSuccess = document.querySelector("#suppliers-success");
const productForm = document.querySelector("#product-form");
const productEditor = productForm.closest("dialog");
const productDirectoryForm = document.querySelector("#product-directory-form");
const productDirectoryEditor = productDirectoryForm.closest("dialog");
const productsBase = "/api/urunler";
const productCategoriesBase = "/api/urun-kategorileri";
const suppliersBase = "/api/tedarikciler";
let productBeingEdited = null;
let productDirectoryTarget;

function productSelectOptions(rows, key) {
  return rows.map((row) => [row[`${key}_id`], row[`${key}_adi`]]);
}

function confirmProductRemoval({ path, name, title, feedback, onSuccess }) {
  showMessage(feedback);
  openConfirmation({
    path, title,
    description: `“${name}” kalıcı olarak silinecek.`,
    onSuccess: () => {
      showMessage(feedback, `“${name}” silindi.`);
      onSuccess();
    },
  });
}

function renderProducts(products, filtered) {
  const labels = [...productsTable.querySelectorAll("th")].map((heading) => heading.textContent);
  const rows = products.map((product) => {
    const { urun_id: id, urun_adi: name, aktif_mi: active, stok_miktari: stock } = product;
    const actions = actionsGroup(
      textButton("Düzenle", `${name} — Düzenle`, () => openProductEditor(id)),
      textButton(active ? "Pasife al" : "Aktifleştir", `${name} — ${active ? "Pasife al" : "Aktifleştir"}`,
        () => confirmProductStatus(product), "notes-action"),
      textButton("Sil", `${name} — Ürünü sil`, () => confirmProductRemoval({
        path: `${productsBase}/${id}`, name, title: "Ürün silinsin mi?", feedback: productsSuccess,
        onSuccess: () => {
          productsSearch.run();
          productsSearch.input.focus();
        },
      }), "remove-action"),
    );
    const quantity = `${countFormat.format(stock)} adet`;
    const row = tableRow(labels, [
      String(id), name, product.kategori_adi, product.tedarikci_adi,
      stock === 0 ? stackedText(quantity, "Stok yok", "stock-flag") : quantity,
      pill(active ? "Aktif" : "Pasif", active ? "is-active" : "is-inactive"), actions,
    ]);
    row.dataset.productId = id;
    return row;
  });
  productsTable.tBodies[0].replaceChildren(...rows);
  productsTable.hidden = !rows.length;
  document.querySelector("#products-count").textContent = `${countFormat.format(rows.length)} ürün`;
  showMessage(document.querySelector("#products-empty"), rows.length ? "" : (
    filtered ? "Arama ve filtrelerle eşleşen ürün bulunamadı." : "Henüz ürün kaydı yok."
  ));
}

const productsSearch = createSearch(productsFilterForm, {
  path: () => !productsView.hidden && productsBase,
  filters: () => [...new FormData(productsFilterForm)].filter(([name]) => name !== "q"),
  loading: document.querySelector("#products-loading"),
  error: document.querySelector("#products-error"),
  render: renderProducts,
});
productsSearch.input.addEventListener("input", () => showMessage(productsSuccess));
productsFilterForm.addEventListener("change", (event) => {
  if (event.target.matches("select")) {
    showMessage(productsSuccess);
    productsSearch.run();
  }
});

function loadProductOptions() {
  if (productsView.hidden) return;
  const retry = document.querySelector("#product-options-retry");
  retry.hidden = true;
  readPanel(productsView, document.querySelector("#product-options-loading"), document.querySelector("#product-options-error"),
    (controller) => Promise.all([
      requestJson(productCategoriesBase, { controller }),
      requestJson(suppliersBase, { controller }),
    ]),
    ([categories, suppliers]) => {
      const { kategori_id, tedarikci_id } = productsFilterForm.elements;
      const category = kategori_id.value;
      const supplier = tedarikci_id.value;
      fillSelect(kategori_id, "Tümü", productSelectOptions(categories, "kategori"));
      fillSelect(tedarikci_id, "Tümü", productSelectOptions(suppliers, "tedarikci"));
      if (category !== kategori_id.value || supplier !== tedarikci_id.value) productsSearch.run();
    }, () => { retry.hidden = false; });
}

function openProductEditor(id = null) {
  productBeingEdited = id;
  productForm.reset();
  showMessage(productsSuccess);
  const fields = productForm.querySelector(".editor-fields");
  const submit = productForm.querySelector("[type=submit]");
  fields.hidden = true;
  submit.disabled = true;
  document.querySelector("#product-editor-title").textContent = id === null ? "Yeni ürün" : "Ürünü düzenle";
  productEditor.showModal();
  readPanel(productEditor, document.querySelector("#product-editor-loading"), productForm.querySelector(".form-error"),
    (controller) => Promise.all([
      requestJson(productCategoriesBase, { controller }),
      requestJson(suppliersBase, { controller }),
      id === null ? null : requestJson(`${productsBase}/${id}`, { controller }),
    ]),
    ([categories, suppliers, product]) => {
      const { urun_adi, kategori_id, tedarikci_id } = productForm.elements;
      fillSelect(kategori_id, "Kategori seçin", productSelectOptions(categories, "kategori"));
      fillSelect(tedarikci_id, "Tedarikçi seçin", productSelectOptions(suppliers, "tedarikci"));
      urun_adi.value = product?.urun_adi ?? "";
      kategori_id.value = product?.kategori_id ?? "";
      tedarikci_id.value = product?.tedarikci_id ?? "";
      fields.hidden = false;
      submit.disabled = !categories.length || !suppliers.length;
      if (submit.disabled) formError(productForm, "Ürün kaydetmek için bir kategori ve bir tedarikçi kaydı gerekli.");
      urun_adi.focus();
    });
}

document.querySelector("#product-add").addEventListener("click", () => openProductEditor());
document.querySelector("#product-options-retry").addEventListener("click", loadProductOptions);
productForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (productForm.querySelector("[type=submit]").disabled) return;
  const { urun_adi, kategori_id, tedarikci_id } = Object.fromEntries(new FormData(productForm));
  const body = {
    urun_adi, kategori_id: kategori_id === "" ? null : Number(kategori_id),
    tedarikci_id: tedarikci_id === "" ? null : Number(tedarikci_id),
  };
  const id = productBeingEdited;
  const path = id === null ? productsBase : `${productsBase}/${id}`;
  save(productForm, () => requestJson(path, { method: id === null ? "POST" : "PUT", body }), (product) => {
    productEditor.close();
    if (id === null) productsFilterForm.reset();
    showMessage(productsSuccess, `“${product.urun_adi}” ${id === null ? "eklendi" : "güncellendi"}.`);
    productsSearch.run();
    productsSearch.input.focus();
  });
});

function confirmProductStatus(product) {
  const path = `${productsBase}/${product.urun_id}`;
  const active = !product.aktif_mi;
  const name = product.urun_adi;
  showMessage(productsSuccess);
  openConfirmation({
    title: active ? "Ürün aktifleştirilsin mi?" : "Ürün pasife alınsın mı?",
    description: active
      ? `“${name}” yeniden stok hareketlerinde kullanılabilecek.`
      : `“${name}” yeni stok hareketlerinde kullanılamayacak. Mevcut stok hareketleri korunacak. Ürün pasife alınırken stok miktarı sıfır olmalı.`,
    label: active ? "Aktifleştir" : "Pasife al",
    request: async () => {
      const { urun_adi, kategori_id, tedarikci_id } = await requestJson(path);
      return requestJson(path, { method: "PUT", body: { urun_adi, kategori_id, tedarikci_id, aktif_mi: active } });
    },
    onSuccess: (updated) => {
      showMessage(productsSuccess, `“${updated.urun_adi}” ${updated.aktif_mi ? "aktifleştirildi" : "pasife alındı"}.`);
      productsSearch.run();
      productsSearch.input.focus();
    },
  });
}

function renderProductCategories(categories, filtered) {
  const items = categories.map((category) => {
    const { kategori_id: id, kategori_adi: name } = category;
    const actions = actionsGroup(
      textButton("Düzenle", `${name} — Kategoriyi düzenle`, () => openProductDirectoryEditor("category", category)),
      textButton("Sil", `${name} — Kategoriyi sil`, () => confirmProductRemoval({
        path: `${productCategoriesBase}/${id}`, name, title: "Ürün kategorisi silinsin mi?", feedback: categoriesSuccess,
        onSuccess: () => {
          loadProductOptions();
          productCategoriesSearch.run();
          productCategoriesSearch.input.focus();
        },
      }), "remove-action"),
    );
    const item = directoryItem(name, actions);
    item.dataset.productCategoryId = id;
    return item;
  });
  document.querySelector("#product-categories-list").replaceChildren(...items);
  showMessage(document.querySelector("#product-categories-empty"), items.length ? "" : (
    filtered ? "Aramanızla eşleşen ürün kategorisi bulunamadı." : "Henüz ürün kategorisi yok."
  ));
}

const productCategoriesSearch = createSearch(document.querySelector("#product-categories-search"), {
  path: () => !productsView.hidden && productCategoriesBase,
  loading: document.querySelector("#product-categories-loading"),
  error: document.querySelector("#product-categories-error"),
  render: renderProductCategories,
});
productCategoriesSearch.input.addEventListener("input", () => showMessage(categoriesSuccess));

function renderSuppliers(suppliers, filtered) {
  const table = document.querySelector("#suppliers-table");
  const labels = [...table.querySelectorAll("th")].map((heading) => heading.textContent);
  const rows = suppliers.map((supplier) => {
    const { tedarikci_id: id, tedarikci_adi: name, telefon } = supplier;
    const actions = actionsGroup(
      textButton("Düzenle", `${name} — Tedarikçiyi düzenle`, () => openProductDirectoryEditor("supplier", supplier)),
      textButton("Sil", `${name} — Tedarikçiyi sil`, () => confirmProductRemoval({
        path: `${suppliersBase}/${id}`, name, title: "Tedarikçi silinsin mi?", feedback: suppliersSuccess,
        onSuccess: () => {
          loadProductOptions();
          suppliersSearch.run();
          suppliersSearch.input.focus();
        },
      }), "remove-action"),
    );
    const row = tableRow(labels, [String(id), name, telefon, actions]);
    row.dataset.supplierId = id;
    return row;
  });
  table.tBodies[0].replaceChildren(...rows);
  table.hidden = !rows.length;
  showMessage(document.querySelector("#suppliers-empty"), rows.length ? "" : (
    filtered ? "Aramanızla eşleşen tedarikçi bulunamadı." : "Henüz tedarikçi kaydı yok."
  ));
}

const suppliersSearch = createSearch(document.querySelector("#suppliers-search"), {
  path: () => !productsView.hidden && suppliersBase,
  loading: document.querySelector("#suppliers-loading"),
  error: document.querySelector("#suppliers-error"),
  render: renderSuppliers,
});
suppliersSearch.input.addEventListener("input", () => showMessage(suppliersSuccess));

function openProductDirectoryEditor(kind, record = null) {
  const supplier = kind === "supplier";
  const id = record ? (supplier ? record.tedarikci_id : record.kategori_id) : null;
  const { record_name, telefon } = productDirectoryForm.elements;
  const fields = productDirectoryForm.querySelector(".editor-fields");
  const submit = productDirectoryForm.querySelector("[type=submit]");
  const load = supplier && id !== null;
  productDirectoryTarget = { supplier, id };
  productDirectoryForm.reset();
  showMessage(supplier ? suppliersSuccess : categoriesSuccess);
  formError(productDirectoryForm, "");
  fields.hidden = load;
  submit.disabled = load;
  telefon.disabled = !supplier;
  document.querySelector("#product-directory-phone").hidden = !supplier;
  document.querySelector("#product-directory-name-label").textContent = supplier ? "Tedarikçi adı" : "Kategori adı";
  document.querySelector("#product-directory-editor-title").textContent = supplier
    ? (id === null ? "Yeni tedarikçi" : "Tedarikçiyi düzenle")
    : (id === null ? "Yeni ürün kategorisi" : "Ürün kategorisini düzenle");
  document.querySelector("#product-directory-loading").hidden = true;
  productDirectoryEditor.showModal();
  if (!load) {
    record_name.value = record?.kategori_adi ?? "";
    record_name.focus();
    return;
  }
  readPanel(productDirectoryEditor, document.querySelector("#product-directory-loading"),
    productDirectoryForm.querySelector(".form-error"),
    (controller) => requestJson(`${suppliersBase}/${id}`, { controller }),
    (current) => {
      record_name.value = current.tedarikci_adi;
      telefon.value = current.telefon;
      fields.hidden = false;
      submit.disabled = false;
      record_name.focus();
    });
}

document.querySelector("#product-category-add").addEventListener("click", () => openProductDirectoryEditor("category"));
document.querySelector("#supplier-add").addEventListener("click", () => openProductDirectoryEditor("supplier"));
productDirectoryForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (productDirectoryForm.querySelector("[type=submit]").disabled) return;
  const { supplier, id } = productDirectoryTarget;
  const { record_name, telefon } = Object.fromEntries(new FormData(productDirectoryForm));
  const body = supplier ? { tedarikci_adi: record_name, telefon } : { kategori_adi: record_name };
  const base = supplier ? suppliersBase : productCategoriesBase;
  const path = id === null ? base : `${base}/${id}`;
  const search = supplier ? suppliersSearch : productCategoriesSearch;
  save(productDirectoryForm, () => requestJson(path, { method: id === null ? "POST" : "PUT", body }), (updated) => {
    productDirectoryEditor.close();
    const name = supplier ? updated.tedarikci_adi : updated.kategori_adi;
    if (id === null) search.input.value = "";
    showMessage(supplier ? suppliersSuccess : categoriesSuccess, `“${name}” ${id === null ? "eklendi" : "güncellendi"}.`);
    loadProductOptions();
    search.run();
    if (id !== null) productsSearch.run();
    search.input.focus();
  });
});

const movementsView = document.querySelector("#movements-view");
const movementsFilterForm = document.querySelector("#movements-search");
const movementsTable = document.querySelector("#movements-table");
const movementsSuccess = document.querySelector("#movements-success");
const movementForm = document.querySelector("#movement-form");
const movementEditor = movementForm.closest("dialog");
const movementDetail = document.querySelector("#movement-detail");
const movementsBase = "/api/stok-hareketleri";
const movementUnits = (value) => `${countFormat.format(value)} adet`;
let movementProducts = new Map();

function movementPerson(movement) {
  return `${movement.personel_ad} ${movement.personel_soyad}`;
}

function movementTypeLabel(type) {
  return pill(type, type === "Giriş" ? "is-active" : "is-inactive");
}

function renderMovements(movements, filtered) {
  const labels = [...movementsTable.querySelectorAll("th")].map((heading) => heading.textContent);
  const rows = movements.map((movement) => {
    const id = movement.hareket_id;
    const time = movement.hareket_zamani;
    const details = textButton("Detaylar", `Stok hareketi ${id} — Detaylar`, () => openMovementDetails(id), "notes-action");
    const row = tableRow(labels, [
      String(id), movement.urun_adi, movementPerson(movement), movementTypeLabel(movement.hareket_turu),
      movementUnits(movement.miktar), stackedText(displayDate(time.slice(0, 10)), bookingTimeElement(time)), actionsGroup(details),
    ]);
    row.dataset.movementId = id;
    return row;
  });
  movementsTable.tBodies[0].replaceChildren(...rows);
  movementsTable.hidden = !rows.length;
  document.querySelector("#movements-count").textContent = `${countFormat.format(rows.length)} hareket`;
  showMessage(document.querySelector("#movements-empty"), rows.length ? "" : (
    filtered ? "Arama ve filtrelerle eşleşen stok hareketi bulunamadı." : "Henüz stok hareketi kaydı yok."
  ));
}

const movementsSearch = createSearch(movementsFilterForm, {
  path: () => !movementsView.hidden && movementsBase,
  filters: () => [...new FormData(movementsFilterForm)].filter(([name]) => name !== "q"),
  loading: document.querySelector("#movements-loading"),
  error: document.querySelector("#movements-error"),
  render: renderMovements,
});

movementsSearch.input.addEventListener("input", () => showMessage(movementsSuccess));
movementsFilterForm.addEventListener("change", (event) => {
  if (event.target.matches("select, [type=date]")) {
    showMessage(movementsSuccess);
    movementsSearch.run();
  }
});

function loadMovementFilters() {
  const retry = document.querySelector("#movement-filters-retry");
  const { urun_id, personel_id } = movementsFilterForm.elements;
  retry.hidden = true;
  readPanel(movementsView, document.querySelector("#movement-filters-loading"), document.querySelector("#movement-filters-error"),
    (controller) => Promise.all([
      requestJson(productsBase, { controller }),
      requestJson(staffBase, { controller }),
    ]),
    ([products, staff]) => {
      fillSelect(urun_id, "Tümü", productSelectOptions(products, "urun"));
      fillSelect(personel_id, "Tümü", staff.map((person) => [person.kisi_id, fullName(person)]));
    }, () => { retry.hidden = false; });
}

function openMovementDetails(id) {
  const facts = document.querySelector("#movement-detail-facts");
  facts.hidden = true;
  document.querySelector("#movement-detail-name").textContent = `#${id}`;
  movementDetail.showModal();
  readPanel(movementDetail, document.querySelector("#movement-detail-loading"), document.querySelector("#movement-detail-error"),
    (controller) => requestJson(`${movementsBase}/${id}`, { controller }),
    (movement) => {
      document.querySelector("#movement-detail-name").textContent = `#${id} · ${movement.urun_adi}`;
      facts.replaceChildren(
        detailFact("Hareket ID", String(id)),
        detailFact("Ürün", movement.urun_adi),
        detailFact("Personel", movementPerson(movement)),
        detailFact("Hareket türü", movementTypeLabel(movement.hareket_turu)),
        detailFact("Miktar", movementUnits(movement.miktar)),
        detailFact("Tarih ve saat", localDateTimeText(movement.hareket_zamani)),
      );
      facts.hidden = false;
    });
}

function movementForecast(product, type, quantity) {
  if (!product || !type || !Number.isSafeInteger(quantity) || quantity < 1) return null;
  return product.stok_miktari + (type === "Giriş" ? quantity : -quantity);
}

function renderMovementPreview() {
  const { urun_id, hareket_turu, miktar } = movementForm.elements;
  const product = movementProducts.get(Number(urun_id.value));
  const forecast = movementForecast(product, hareket_turu.value, miktar.valueAsNumber);
  document.querySelector("#movement-current-stock").textContent = product ? movementUnits(product.stok_miktari) : "—";
  document.querySelector("#movement-estimated-stock").textContent = forecast === null
    ? "—" : forecast < 0 ? "Yetersiz stok" : movementUnits(forecast);
  document.querySelector("#movement-stock-warning").hidden = !(forecast < 0);
}

function loadMovementFormOptions() {
  const fields = movementForm.querySelector(".movement-editor-grid");
  const submit = movementForm.querySelector("[type=submit]");
  const { urun_id, personel_id } = movementForm.elements;
  submit.disabled = true;
  readPanel(movementEditor, document.querySelector("#movement-editor-loading"), movementForm.querySelector(".form-error"),
    (controller) => Promise.all([
      requestJson(`${productsBase}?aktif_mi=true`, { controller }),
      requestJson(`${staffBase}?durum=calisiyor`, { controller }),
    ]),
    ([products, staff]) => {
      movementProducts = new Map(products.map((product) => [product.urun_id, product]));
      fillSelect(urun_id, "Ürün seçin", productSelectOptions(products, "urun"));
      fillSelect(personel_id, "Personel seçin", staff.map((person) => [person.kisi_id, fullName(person)]));
      if (fields.hidden) {
        fields.hidden = false;
        urun_id.focus();
      }
      submit.disabled = !products.length || !staff.length;
      if (submit.disabled) formError(movementForm, "Stok hareketi için aktif bir ürün ve çalışan bir personel gerekli.");
      renderMovementPreview();
    });
}

document.querySelector("#movement-filters-retry").addEventListener("click", loadMovementFilters);
document.querySelector("#movement-add").addEventListener("click", () => {
  movementForm.reset();
  movementForm.querySelector(".movement-editor-grid").hidden = true;
  showMessage(movementsSuccess);
  movementEditor.showModal();
  loadMovementFormOptions();
});
movementForm.addEventListener("change", renderMovementPreview);
movementForm.elements.miktar.addEventListener("input", renderMovementPreview);
movementForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (movementForm.querySelector("[type=submit]").disabled) return;
  const { urun_id, personel_id, hareket_turu, miktar } = movementForm.elements;
  const product = movementProducts.get(Number(urun_id.value));
  const type = hareket_turu.value;
  const quantity = miktar.valueAsNumber;
  if (!product || !personel_id.value || !type) {
    formError(movementForm, "Ürün, personel ve hareket türünü seçin.");
    return;
  }
  const forecast = movementForecast(product, type, quantity);
  if (forecast === null) {
    formError(movementForm, "Miktar pozitif bir tam sayı olmalıdır.");
    miktar.focus();
    return;
  }
  const body = { urun_id: product.urun_id, personel_id: Number(personel_id.value), hareket_turu: type, miktar: quantity };
  openConfirmation({
    title: "Stok hareketi kaydedilsin mi?",
    description: "Hareket kaydedildikten sonra düzeltme için ters yönlü yeni bir hareket oluşturabilirsiniz.",
    facts: [
      detailFact("Ürün", product.urun_adi),
      detailFact("Personel", personel_id.selectedOptions[0].textContent),
      detailFact("Hareket türü", movementTypeLabel(type)),
      detailFact("Miktar", movementUnits(quantity)),
      detailFact("Mevcut stok", movementUnits(product.stok_miktari)),
      detailFact("Tahmini işlem sonrası stok", forecast < 0 ? "Yetersiz stok" : movementUnits(forecast)),
    ],
    label: "Hareketi kaydet",
    request: async (isCurrent) => {
      try {
        return await requestJson(movementsBase, { method: "POST", body });
      } catch (failure) {
        if (failure.status === 409 && isCurrent()) loadMovementFormOptions();
        throw failure;
      }
    },
    onSuccess: (movement) => {
      movementEditor.close();
      movementsFilterForm.reset();
      const direction = movement.hareket_turu === "Giriş" ? "girişi" : "çıkışı";
      showMessage(movementsSuccess, `“${movement.urun_adi}” için ${movementUnits(movement.miktar)} stok ${direction} kaydedildi. Güncel stok ${movementUnits(movement.stok_miktari)}.`);
      movementsSearch.run();
      movementsSearch.input.focus();
    },
  });
});

const dialogs = [
  customerEditor, notesDialog, staffEditor, roleEditor, skillsDialog, weekDialog, hoursEditor,
  serviceEditor, serviceCategoryEditor, bookingEditor, bookingDetails, bookingTimeEditor,
  paymentEditor, paymentDetails, productEditor, productDirectoryEditor, movementEditor, movementDetail, deleteDialog,
];
for (const dialog of dialogs) {
  for (const button of dialog.querySelectorAll("[data-close]")) {
    button.addEventListener("click", () => {
      if (!dialog.querySelector("[data-busy]")) dialog.close();
    });
  }
  dialog.addEventListener("cancel", (event) => {
    if (dialog.querySelector("[data-busy]")) event.preventDefault();
  });
  dialog.addEventListener("close", () => {
    if (!dialog.open) cancelPanelRead(dialog);
  });
}

for (const form of [customerForm, noteForm, staffForm, roleForm, skillForm, hoursForm,
  serviceForm, serviceCategoryForm, bookingForm, bookingTimeForm, paymentForm, productForm, productDirectoryForm, movementForm]) {
  form.addEventListener("input", () => formError(form, ""));
}

function refreshViewLists(view) {
  if (view === "musteriler") customerSearch.run();
  if (view === "personel") {
    staffSearch.run();
    loadRoles();
  }
  if (view === "hizmetler") {
    servicesSearch.run();
    serviceCategoriesSearch.run();
    loadServiceCategoryOptions();
  }
  if (view === "randevular") {
    bookingSearch.run();
    loadBookingFilters();
  }
  if (view === "odemeler") {
    loadPendingPayments();
    paymentSearch.run();
    loadPaymentMethods();
  }
  if (view === "urunler") {
    productsSearch.run();
    productCategoriesSearch.run();
    suppliersSearch.run();
    loadProductOptions();
  }
  if (view === "stok-hareketleri") {
    movementsSearch.run();
    loadMovementFilters();
  }
  if (view === "genel-bakis" && (!refresh.disabled || panel.hidden)) loadDashboard();
}

function showView(focusHeading = false) {
  const views = {
    "genel-bakis": dashboardView, musteriler: customersView, personel: staffView,
    hizmetler: servicesView, randevular: bookingView, odemeler: paymentsView, urunler: productsView,
    "stok-hareketleri": movementsView,
  };
  const anchor = location.hash.slice(1);
  const view = Object.hasOwn(views, anchor) ? anchor : "genel-bakis";
  if (activeView === view) return;
  activeView = view;
  viewVersion += 1;
  // The server may commit after navigation. Release the old UI without canceling its write.
  for (const unlock of pendingSaves.values()) unlock();
  cancelCustomerDetail();
  noteSearch.cancel();
  cancelPanelRead(bookingServices);
  const selectedView = views[view];
  for (const section of Object.values(views)) section.hidden = section !== selectedView;

  for (const page of document.querySelectorAll(".nav-pages a")) {
    const current = page.hash === `#${view}`;
    page.classList.toggle("nav-current", current);
    if (current) page.setAttribute("aria-current", "page");
    else page.removeAttribute("aria-current");
  }
  const heading = selectedView.querySelector("h1");
  document.title = `${heading.textContent} | Kadın Kuaförü Yönetim Sistemi`;

  for (const dialog of [...dialogs].reverse()) {
    if (dialog.open) {
      cancelPanelRead(dialog);
      dialog.close();
    }
  }
  if (view !== "musteriler") customerSearch.cancel();
  if (view !== "personel") {
    staffSearch.cancel();
    cancelPanelRead(staffView);
  }
  if (view !== "hizmetler") {
    servicesSearch.cancel();
    serviceCategoriesSearch.cancel();
    cancelPanelRead(servicesView);
  }
  if (view !== "randevular") {
    bookingSearch.cancel();
    cancelPanelRead(bookingView);
  }
  if (view !== "odemeler") {
    paymentSearch.cancel();
    cancelPanelRead(paymentPending);
    cancelPanelRead(paymentsView);
  }
  if (view !== "urunler") {
    productsSearch.cancel();
    productCategoriesSearch.cancel();
    suppliersSearch.cancel();
    cancelPanelRead(productsView);
  }
  if (view !== "stok-hareketleri") {
    movementsSearch.cancel();
    cancelPanelRead(movementsView);
  }
  refreshViewLists(view);
  if (focusHeading) {
    heading.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
}

const todayInIstanbul = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Istanbul" }).format(new Date());
dateLabel.dateTime = todayInIstanbul;
dateLabel.textContent = calendarDate(todayInIstanbul);
dateLabel.hidden = false;

document.querySelector(".skip-link").addEventListener("click", (event) => {
  event.preventDefault();
  document.querySelector("#icerik").focus();
});
window.addEventListener("hashchange", () => showView(true));
showView();
