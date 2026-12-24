/**
 * Escáner real de producción: login con usuario y clave reales (mismo
 * iniciarSesion/elegirContexto/obtenerMiLibro que ya usa Index.html del
 * proyecto de Apps Script, vía las acciones "real_*" de doPost —
 * 28_EscanerReal_Backend.gs), abre o reusa la sesión de hoy, lee con la
 * cámara el carné QR real de cada integrante (o lo busca por apellido si
 * no lo tiene) y encola la marca para enviarla ni bien haya señal — nunca
 * se pierde una marca por quedarse sin señal (PLAN GENERAL §5).
 *
 * No construye un "pase" aparte: el token normal de 12 horas
 * (VENCE_SESION_MS, 06_Fase1_Backend.gs) alcanza casi siempre; una
 * actividad que cruce la medianoche no está cubierta todavía (ver
 * 28_EscanerReal_Backend.gs).
 */

var estado = {
  token: null,
  preToken: null,
  nombre: '',
  grupoId: null,
  seccionId: null, // '' para coordinador en actividad conjunta, null si no aplica
  anio: null,
  sesionId: null,
  tituloSesion: '',
  roster: [], // [{personaId, nombre}], descargado con señal
  marcados: [], // personaId de quien ya tiene marca en esta sesión (servidor + optimista)
  verificandoCarne: false, // solo mientras espera la respuesta de real_verificar_carne
  ultimoQrLeido: null,
  ultimoQrLeidoEn: 0,
  ultimoNombreLeido: '',
  camaraActiva: false,
  stream: null
};

function endpointUrl_() {
  return localStorage.getItem('endpoint_url') || '';
}

// --- Sesión activa persistida: para no perder "abrir sesión" si refrescan
// la página sin querer (se guarda recién al abrir sesión, se borra al
// cerrar sección o salir) ---

function guardarSesionActiva_() {
  localStorage.setItem('sesion_activa', JSON.stringify({
    token: estado.token, nombre: estado.nombre, grupoId: estado.grupoId,
    seccionId: estado.seccionId, anio: estado.anio, sesionId: estado.sesionId,
    tituloSesion: estado.tituloSesion
  }));
}

function borrarSesionActiva_() {
  localStorage.removeItem('sesion_activa');
}

async function restaurarSesionActivaSiHay_() {
  var guardada = localStorage.getItem('sesion_activa');
  if (!guardada) return false;
  var datos = JSON.parse(guardada);
  estado.token = datos.token;
  estado.nombre = datos.nombre;
  estado.grupoId = datos.grupoId;
  estado.seccionId = datos.seccionId;
  estado.anio = datos.anio;
  estado.sesionId = datos.sesionId;
  estado.tituloSesion = datos.tituloSesion;

  var continuarRestaurando_ = async function () {
    document.getElementById('titulo-escaner').textContent = estado.tituloSesion;
    mostrarVista('vista-escaner');
    await descargarListaDeSeccion_();
    await descargarMarcadosDeSesion_();
    renderizarRoster_();
    sincronizarCola_(1000);
    iniciarRefrescoMarcados_();
  };

  // Antes de mostrar cualquier dato de la sesión guardada (grupo, sección,
  // roster), pide el PIN de este dispositivo. Una sesión guardada de antes
  // de que existiera esta protección (o la primera vez en este celular) no
  // tiene PIN todavía: se le pide configurar uno ahora, no se restaura sin
  // protección por ese hueco de migración.
  if (pinLocalHashGuardado_()) {
    pedirDesbloqueoPin_(continuarRestaurando_);
  } else {
    pedirConfigurarPin_(continuarRestaurando_);
  }
  return true;
}

// Mientras se está escaneando, se vuelve a preguntar al servidor cada 12s
// quién más ya quedó marcado — así, si otro celular (otro guía apoyando en
// la misma sesión) marca a alguien, este celular lo sabe en segundos y dos
// celulares no se ofrecen a marcar a la misma persona por una carrera entre
// "ya lo marcaron" y "todavía no me entero".
var temporizadorRefrescoMarcados_ = null;
function iniciarRefrescoMarcados_() {
  detenerRefrescoMarcados_();
  temporizadorRefrescoMarcados_ = setInterval(async function () {
    await descargarMarcadosDeSesion_();
    renderizarRoster_(document.getElementById('campo-buscar-apellido').value);
  }, 12000);
}
function detenerRefrescoMarcados_() {
  clearInterval(temporizadorRefrescoMarcados_);
  temporizadorRefrescoMarcados_ = null;
}

function mostrarVista(id) {
  ['vista-config', 'vista-login', 'vista-selector', 'vista-pin-configurar', 'vista-pin-bloqueo', 'vista-abrir-sesion', 'vista-escaner'].forEach(function (otro) {
    document.getElementById(otro).classList.toggle('oculto', otro !== id);
  });
}

// --- PIN local del celular: capa de conveniencia, nunca reemplaza la clave
// real ni se manda al servidor (ver pinLocal.js para la decisión pura y su
// porqué). Guarda solo un hash + un contador de intentos, ambos en
// localStorage de este mismo dispositivo. ---

function pinLocalHashGuardado_() {
  return localStorage.getItem('pin_local_hash');
}

function pinLocalIntentosFallidos_() {
  return parseInt(localStorage.getItem('pin_local_intentos') || '0', 10);
}

function pinLocalRegistrarIntentoFallido_() {
  localStorage.setItem('pin_local_intentos', String(pinLocalIntentosFallidos_() + 1));
}

function pinLocalLimpiarIntentos_() {
  localStorage.setItem('pin_local_intentos', '0');
}

function pinLocalGuardar_(pin) {
  localStorage.setItem('pin_local_hash', pinLocalHash(pin));
  pinLocalLimpiarIntentos_();
}

function pinLocalOlvidar_() {
  localStorage.removeItem('pin_local_hash');
  pinLocalLimpiarIntentos_();
}

// Guarda qué hacer después de configurar/desbloquear el PIN — nunca se
// persiste (es una referencia a función en memoria, válida solo durante esta
// carga de página).
var pinContinuarDespues_ = null;

// Login real recién verificado contra el servidor, o sesión restaurada de
// antes de que existiera esta función: momento natural para (re)configurar
// el PIN de este dispositivo — "quien tiene el celular ahora mismo" acaba de
// demostrar que tiene la clave real, o se le pide ponerle PIN antes de ver
// datos de una sesión guardada que nunca tuvo uno.
function pedirConfigurarPin_(continuarDespues) {
  pinContinuarDespues_ = continuarDespues;
  document.getElementById('campo-pin-nuevo').value = '';
  document.getElementById('campo-pin-confirmar').value = '';
  document.getElementById('mensaje-pin-configurar').textContent = '';
  mostrarVista('vista-pin-configurar');
}

document.getElementById('boton-pin-guardar').addEventListener('click', function () {
  var nuevo = document.getElementById('campo-pin-nuevo').value.trim();
  var confirmar = document.getElementById('campo-pin-confirmar').value.trim();
  var mensaje = document.getElementById('mensaje-pin-configurar');
  if (!pinLocalFormatoValido(nuevo)) {
    mensaje.textContent = 'El PIN debe tener exactamente 4 dígitos.';
    return;
  }
  if (nuevo !== confirmar) {
    mensaje.textContent = 'Los dos PIN no coinciden.';
    return;
  }
  pinLocalGuardar_(nuevo);
  var continuar = pinContinuarDespues_;
  pinContinuarDespues_ = null;
  if (continuar) continuar();
});

// Pantalla de bloqueo al restaurar una sesión guardada: pide el PIN de este
// dispositivo ANTES de mostrar grupo/sección/roster. Un PIN incorrecto
// repetido NUNCA borra la sesión guardada ni la cola de marcas pendientes
// (eso sería perder trabajo real sin señal) — solo deja la pantalla
// bloqueada hasta el PIN correcto o hasta "Olvidé mi PIN".
function pedirDesbloqueoPin_(continuarDespues) {
  pinContinuarDespues_ = continuarDespues;
  document.getElementById('campo-pin-desbloquear').value = '';
  var mensaje = document.getElementById('mensaje-pin-bloqueo');
  mensaje.textContent = pinLocalDebeBloquear(pinLocalIntentosFallidos_())
    ? 'Demasiados intentos. Usa "Olvidé mi PIN" para entrar con tu ID y clave.'
    : '';
  mostrarVista('vista-pin-bloqueo');
}

document.getElementById('boton-pin-desbloquear').addEventListener('click', function () {
  var ingresado = document.getElementById('campo-pin-desbloquear').value.trim();
  var mensaje = document.getElementById('mensaje-pin-bloqueo');
  if (pinLocalDebeBloquear(pinLocalIntentosFallidos_())) {
    mensaje.textContent = 'Demasiados intentos. Usa "Olvidé mi PIN" para entrar con tu ID y clave.';
    return;
  }
  if (pinLocalVerificar(pinLocalHashGuardado_(), ingresado)) {
    pinLocalLimpiarIntentos_();
    var continuar = pinContinuarDespues_;
    pinContinuarDespues_ = null;
    if (continuar) continuar();
    return;
  }
  pinLocalRegistrarIntentoFallido_();
  var restantes = PIN_LOCAL_MAX_INTENTOS - pinLocalIntentosFallidos_();
  mensaje.textContent = restantes > 0
    ? ('PIN incorrecto. Te quedan ' + restantes + ' intento(s).')
    : 'Demasiados intentos. Usa "Olvidé mi PIN" para entrar con tu ID y clave.';
});

// "Olvidé mi PIN" nunca salta el PIN sin credenciales reales: borra el PIN
// de este dispositivo (para poder configurar uno nuevo luego) y manda a un
// login real de ID+clave contra el servidor — nunca deja continuar sin eso.
// No borra la sesión guardada ni la cola: si es la misma persona, al volver
// a entrar con su clave real puede "Unirme a esta sesión" (ver
// revisarSesionAbiertaHoy_) y seguir sin perder nada.
document.getElementById('boton-pin-olvide').addEventListener('click', function () {
  pinLocalOlvidar_();
  pinContinuarDespues_ = null;
  document.getElementById('mensaje-login').textContent = '';
  mostrarVista('vista-login');
});

function mostrarEstadoGeneral(texto) {
  document.getElementById('estado-general').textContent = texto;
}

async function llamarBackend_(body) {
  var resp = await fetch(endpointUrl_(), {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(body)
  });
  return resp.json();
}

// --- Configuración del endpoint ---

async function cargarConfigInicial() {
  if (!endpointUrl_()) {
    mostrarVista('vista-config');
    return;
  }
  var restaurada = await restaurarSesionActivaSiHay_();
  if (!restaurada) mostrarVista('vista-login');
}

document.getElementById('boton-guardar-endpoint').addEventListener('click', function () {
  var url = document.getElementById('campo-endpoint').value.trim();
  if (!url) return;
  localStorage.setItem('endpoint_url', url);
  mostrarVista('vista-login');
});

document.getElementById('boton-cambiar-endpoint').addEventListener('click', function () {
  document.getElementById('campo-endpoint').value = endpointUrl_();
  mostrarVista('vista-config');
});

// --- Login ---

document.getElementById('boton-login').addEventListener('click', async function () {
  var personaId = document.getElementById('campo-login-id').value.trim();
  var clave = document.getElementById('campo-login-clave').value;
  var mensaje = document.getElementById('mensaje-login');
  mensaje.textContent = '';
  if (!personaId || !clave) return;

  try {
    var resultado = await llamarBackend_({ action: 'real_login', persona_id: personaId, clave: clave, dispositivo: 'escaner' });
    await manejarResultadoLogin_(resultado);
  } catch (err) {
    mensaje.textContent = 'No se pudo conectar. Revisa tu señal e intenta de nuevo.';
  }
});

async function manejarResultadoLogin_(resultado) {
  var mensaje = document.getElementById('mensaje-login');
  if (!resultado.ok) {
    var mensajes = {
      credenciales_invalidas: 'ID o clave incorrectos.',
      bloqueado: 'Cuenta bloqueada temporalmente por varios intentos fallidos.'
    };
    mensaje.textContent = mensajes[resultado.error] || 'No se pudo iniciar sesión.';
    return;
  }
  if (resultado.sinCargo) {
    mensaje.textContent = 'No tienes ningún cargo vigente este año.';
    return;
  }
  if (resultado.selector) {
    estado.preToken = resultado.preToken;
    mostrarSelector_(resultado.contextos);
    return;
  }
  if (resultado.debeCambiar) {
    mensaje.textContent = 'Debes cambiar tu clave: entra primero a la app web normal para cambiarla, luego vuelve aquí.';
    return;
  }
  estado.token = resultado.token;
  await despuesDeLogin_();
}

function mostrarSelector_(contextos) {
  var contenedor = document.getElementById('lista-selector');
  contenedor.innerHTML = '';
  contextos.forEach(function (c) {
    var boton = document.createElement('button');
    boton.textContent = c.nombreGrupo + ' — ' + c.nombreCargo;
    boton.addEventListener('click', async function () {
      var resultado = await llamarBackend_({ action: 'real_elegir_contexto', pre_token: estado.preToken, trayectoria_id: c.trayectoriaId });
      if (!resultado.ok) {
        mostrarEstadoGeneral('No se pudo elegir ese cargo, intenta de nuevo.');
        return;
      }
      estado.token = resultado.token;
      await despuesDeLogin_();
    });
    contenedor.appendChild(boton);
  });
  mostrarVista('vista-selector');
}

async function despuesDeLogin_() {
  var resultado = await llamarBackend_({ action: 'real_mi_libro', token: estado.token });
  if (!resultado.ok) {
    mostrarEstadoGeneral('No se pudo cargar tu grupo. Vuelve a entrar.');
    mostrarVista('vista-login');
    return;
  }
  if (resultado.nivel !== 'agente' && resultado.nivel !== 'coordinador') {
    mostrarEstadoGeneral('El escáner es solo para agentes y coordinadores de grupo.');
    mostrarVista('vista-login');
    return;
  }
  estado.nombre = resultado.datos.nombre || '';
  estado.grupoId = resultado.datos.grupoId;
  estado.seccionId = resultado.datos.seccionId === null ? '' : resultado.datos.seccionId;
  estado.anio = new Date().getFullYear();

  // Login real recién verificado contra el servidor: momento natural para
  // (re)configurar el PIN de este dispositivo — "quien tiene el celular
  // ahora mismo" acaba de demostrar que tiene la clave real. Se pide
  // siempre, aunque ya hubiera un PIN de antes (mismo criterio: un login
  // real es el único momento en que de verdad sabemos quién tiene el
  // celular en este instante).
  pedirConfigurarPin_(async function () {
    document.getElementById('encabezado-grupo-seccion').textContent =
      resultado.datos.grupo + (estado.seccionId ? ' — sección ' + estado.seccionId : ' — todo el grupo');
    var ahora = new Date();
    document.getElementById('campo-sesion-fecha').value = ahora.toISOString().slice(0, 10);
    document.getElementById('campo-sesion-hora').value =
      String(ahora.getHours()).padStart(2, '0') + ':' + String(ahora.getMinutes()).padStart(2, '0');

    await descargarListaDeSeccion_();
    await revisarSesionAbiertaHoy_();
    mostrarVista('vista-abrir-sesion');

    // Revisión final (auditoría 22 dic 2026): si el token anterior venció con
    // marcas todavía en cola, este login acaba de conseguir uno nuevo — sin
    // esto, nada volvía a intentar la cola hasta la próxima vez que alguien
    // marcara a mano (ver sincronizarCola_: el error sin_permiso no
    // reintenta solo, por diseño — necesita este login).
    sincronizarCola_(1000);
  });
}

// Si otro guía ya abrió una sesión hoy para esta sección, se ofrece unirse
// a ella en vez de volver a escribir fecha/título/clase/hora — evita que,
// por una diferencia de texto, se cree una sesión separada para el mismo
// encuentro real y la asistencia quede partida en dos sesiones distintas.
async function revisarSesionAbiertaHoy_() {
  var bloque = document.getElementById('bloque-sesion-existente');
  try {
    var resultado = await llamarBackend_({ action: 'real_sesion_abierta_hoy', token: estado.token, grupo_id: estado.grupoId, seccion_id: estado.seccionId });
    if (!resultado.ok || !resultado.hay) {
      bloque.classList.add('oculto');
      return;
    }
    document.getElementById('texto-sesion-existente').textContent =
      'Ya hay una sesión de hoy abierta: "' + resultado.titulo + '". Únete en vez de abrir una nueva, para no separar la asistencia.';
    bloque.dataset.sesionId = resultado.sesionId;
    bloque.dataset.titulo = 'Sesión ' + resultado.numero + ' — ' + resultado.titulo;
    bloque.classList.remove('oculto');

    // Si de todos modos llenan el formulario de abajo, que quede
    // precargado con los mismos datos: así, aunque ignoren el botón de
    // unirse, fase2SesionReusable_ (por título+fecha+sección) cae en la
    // MISMA sesión en vez de crear una nueva por una diferencia de texto.
    document.getElementById('campo-sesion-fecha').value = String(resultado.fecha).slice(0, 10);
    document.getElementById('campo-sesion-titulo').value = resultado.titulo;
    document.getElementById('campo-sesion-clase').value = resultado.clase;
    if (resultado.horaCitacion) {
      document.getElementById('campo-sesion-hora').value = String(resultado.horaCitacion).slice(11, 16);
    }
  } catch (err) {
    // sin señal: no se puede saber si hay una sesión abierta — se sigue
    // con el formulario normal, sin bloquear por esto.
    bloque.classList.add('oculto');
  }
}

document.getElementById('boton-unirse-sesion').addEventListener('click', async function () {
  var bloque = document.getElementById('bloque-sesion-existente');
  await entrarAEscanear_(bloque.dataset.sesionId, bloque.dataset.titulo);
});

async function entrarAEscanear_(sesionId, tituloSesion) {
  estado.sesionId = sesionId;
  estado.tituloSesion = tituloSesion;
  estado.marcados = [];
  document.getElementById('titulo-escaner').textContent = tituloSesion;
  guardarSesionActiva_();
  await descargarMarcadosDeSesion_();
  renderizarRoster_();
  mostrarVista('vista-escaner');
  sincronizarCola_(1000);
  iniciarRefrescoMarcados_();
}

async function descargarListaDeSeccion_() {
  try {
    var resultado = await llamarBackend_({ action: 'real_lista_seccion', token: estado.token, grupo_id: estado.grupoId, seccion_id: estado.seccionId });
    if (resultado.ok) {
      estado.roster = resultado.personas;
      localStorage.setItem('roster_cache', JSON.stringify(estado.roster));
      return;
    }
  } catch (err) {
    // sin señal: cae al mismo respaldo de abajo
  }
  // Sin señal, o el servidor respondió con un error (ej. token vencido al
  // restaurar la sesión tras un refresh): se usa la última lista guardada.
  var cache = localStorage.getItem('roster_cache');
  if (cache) estado.roster = JSON.parse(cache);
}

// Quién ya tiene marca en esta sesión (para no ofrecer "marcar" de nuevo a
// quien ya está marcado) — se pide con señal al abrir/restaurar la sesión;
// sin señal se sigue con lo que ya había en estado.marcados (las marcas
// hechas en este mismo celular desde que se abrió la sesión no se pierden,
// aunque no sepa de las que haya hecho otro celular).
async function descargarMarcadosDeSesion_() {
  try {
    var resultado = await llamarBackend_({ action: 'real_marcados_sesion', token: estado.token, grupo_id: estado.grupoId, seccion_id: estado.seccionId, sesion_id: estado.sesionId });
    if (resultado.ok) {
      // Se SUMA a lo que ya había (nunca se reemplaza): si este mismo
      // celular marcó a alguien hace instantes y todavía no hay señal para
      // confirmarlo con el servidor, no debe reaparecer como "pendiente"
      // solo porque el servidor aún no lo sabe.
      resultado.marcados.forEach(function (personaId) {
        if (estado.marcados.indexOf(personaId) === -1) estado.marcados.push(personaId);
      });
    }
  } catch (err) {
    // sin señal: se queda con lo que ya tenía
  }
}

// --- Abrir sesión ---

document.getElementById('boton-abrir-sesion').addEventListener('click', async function () {
  var mensaje = document.getElementById('mensaje-abrir-sesion');
  mensaje.textContent = '';
  var fecha = document.getElementById('campo-sesion-fecha').value;
  var titulo = document.getElementById('campo-sesion-titulo').value.trim();
  var clase = document.getElementById('campo-sesion-clase').value;
  var horaCitacion = document.getElementById('campo-sesion-hora').value;
  if (!fecha || !titulo || !horaCitacion) {
    mensaje.textContent = 'Completa fecha, título y hora de citación.';
    return;
  }
  try {
    var resultado = await llamarBackend_({
      action: 'real_abrir_sesion', token: estado.token, grupo_id: estado.grupoId, seccion_id: estado.seccionId,
      anio: estado.anio, fecha: fecha, titulo: titulo, clase: clase, hora_citacion: horaCitacion
    });
    if (!resultado.ok) {
      var mensajes = {
        sin_permiso: 'No tienes permiso para abrir una sesión en esa sección.',
        sin_libro: 'Tu grupo no tiene libro de asistencia para este año.',
        seccion_no_existe: 'Esa sección no existe en tu grupo.',
        hora_citacion_requerida: 'Falta la hora de citación.'
      };
      mensaje.textContent = mensajes[resultado.error] || 'No se pudo abrir la sesión.';
      return;
    }
    await entrarAEscanear_(resultado.sesionId, 'Sesión ' + resultado.numero + ' — ' + titulo);
  } catch (err) {
    mensaje.textContent = 'No se pudo conectar para abrir la sesión. Necesitas señal para este paso.';
  }
});

// --- Cámara y escaneo ---

document.getElementById('boton-iniciar-camara').addEventListener('click', iniciarCamara_);
document.getElementById('boton-detener-camara').addEventListener('click', detenerCamara_);

async function iniciarCamara_() {
  if (!('BarcodeDetector' in window)) {
    document.getElementById('mensaje-escaner').textContent =
      'Este navegador no puede leer el QR con la cámara. Usa "Buscar por apellido" para marcar.';
    return;
  }
  try {
    var video = document.getElementById('video-camara');
    // Resolución más alta y enfoque continuo: ayuda a que el QR se lea más
    // rápido y sin tener que acercar mucho el carné. Si el celular no
    // soporta algún valor, el navegador lo ignora solo (son "ideal", no
    // obligatorios).
    estado.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 }, focusMode: 'continuous' }
    });
    video.srcObject = estado.stream;
    await video.play();
    estado.camaraActiva = true;
    document.getElementById('boton-iniciar-camara').classList.add('oculto');
    document.getElementById('boton-detener-camara').classList.remove('oculto');
    var detector = new BarcodeDetector({ formats: ['qr_code'] });
    bucleEscaneo_(video, detector);
  } catch (err) {
    document.getElementById('mensaje-escaner').textContent = 'No se pudo abrir la cámara: ' + err.message;
  }
}

function detenerCamara_() {
  estado.camaraActiva = false;
  if (estado.stream) {
    estado.stream.getTracks().forEach(function (t) { t.stop(); });
    estado.stream = null;
  }
  document.getElementById('boton-iniciar-camara').classList.remove('oculto');
  document.getElementById('boton-detener-camara').classList.add('oculto');
}

async function bucleEscaneo_(video, detector) {
  if (!estado.camaraActiva) return;
  if (!estado.verificandoCarne) {
    try {
      var codigos = await detector.detect(video);
      if (codigos.length > 0) {
        await manejarQrDetectado_(codigos[0].rawValue);
      }
    } catch (err) {
      // un frame suelto puede fallar (cámara ajustando foco) — se reintenta solo
    }
  }
  requestAnimationFrame(function () { bucleEscaneo_(video, detector); });
}

// El carné trae el QR en mano: no hace falta que el agente confirme que es
// esa persona con un toque — se marca directo apenas el servidor verifica la
// firma, y se muestra el nombre un momento como aviso (no como pregunta).
// Si la cámara vuelve a leer el MISMO carné segundos después (porque sigue
// en el encuadre mientras el agente atiende a otra persona), se ignora en
// vez de volver a marcar.
async function manejarQrDetectado_(contenidoQr) {
  var ahora = Date.now();
  if (contenidoQr === estado.ultimoQrLeido && (ahora - estado.ultimoQrLeidoEn) < 5000) {
    // Se ignora la relectura, pero sin avisar nada el agente no veía ninguna
    // señal en esta ventana (el banner de mostrarMarcado_ ya se había
    // ocultado a los 2.2s): parecía que el escáner no detectó el carné y
    // volvía a intentar sin necesidad (auditoría 24 dic 2026).
    if (estado.ultimoNombreLeido) mostrarMarcado_(estado.ultimoNombreLeido + ' (ya leído, espera un momento)');
    return;
  }
  estado.ultimoQrLeido = contenidoQr;
  estado.ultimoQrLeidoEn = ahora;

  var horaMarcaIso = new Date().toISOString(); // instante real del escaneo, no el del envío
  estado.verificandoCarne = true;
  try {
    var resultado = await llamarBackend_({
      action: 'real_verificar_carne', token: estado.token, grupo_id: estado.grupoId,
      seccion_id: estado.seccionId, contenido_qr: contenidoQr
    });
    if (!resultado.ok) {
      var mensajes = {
        qr_invalido: 'Ese código no es un carné válido.',
        carne_anulado: 'Ese carné ya no es válido (fue anulado o reemplazado).',
        firma_invalida: 'Ese carné no es válido.',
        persona_fuera_de_seccion: 'Esa persona no es de tu sección.'
      };
      document.getElementById('mensaje-escaner').textContent = mensajes[resultado.error] || 'No se pudo leer ese carné.';
      return;
    }
    estado.ultimoNombreLeido = resultado.nombre;
    if (estado.marcados.indexOf(resultado.personaId) !== -1) {
      mostrarMarcado_(resultado.nombre + ' (ya estaba marcado)');
      return;
    }
    encolarYSincronizar_(resultado.personaId, resultado.nombre, horaMarcaIso);
    mostrarMarcado_(resultado.nombre);
  } catch (err) {
    // Sin señal: no se puede verificar la firma del carné contra el servidor
    // todavía (el PLAN exige verificarla ahí, nunca en el celular) — se
    // avisa en vez de marcar a ciegas.
    document.getElementById('mensaje-escaner').textContent = 'Sin señal: no se pudo verificar ese carné. Reintenta o usa "Buscar por apellido".';
  } finally {
    estado.verificandoCarne = false;
  }
}

var temporizadorMarcado_ = null;
function mostrarMarcado_(texto) {
  document.getElementById('mensaje-escaner').textContent = '';
  document.getElementById('nombre-marcado').textContent = '✓ ' + texto;
  document.getElementById('bloque-marcado').classList.remove('oculto');
  clearTimeout(temporizadorMarcado_);
  temporizadorMarcado_ = setTimeout(function () {
    document.getElementById('bloque-marcado').classList.add('oculto');
  }, 2200);
}

// --- Buscar por apellido (carné olvidado o perdido, PLAN GENERAL §5) ---

function renderizarRoster_(filtro) {
  var contenedor = document.getElementById('lista-pendientes-roster');
  contenedor.innerHTML = '';
  var lista = estado.roster.filter(function (p) {
    if (estado.marcados.indexOf(p.personaId) !== -1) return false; // ya marcado: no ofrecerlo de nuevo
    return !filtro || p.nombre.toUpperCase().indexOf(filtro.toUpperCase()) !== -1;
  });
  lista.forEach(function (p) {
    var fila = document.createElement('div');
    fila.className = 'fila-persona';
    var nombre = document.createElement('span');
    nombre.textContent = p.nombre;
    var boton = document.createElement('button');
    boton.textContent = 'Marcar';
    boton.addEventListener('click', function () {
      encolarYSincronizar_(p.personaId, p.nombre, new Date().toISOString());
    });
    fila.appendChild(nombre);
    fila.appendChild(boton);
    contenedor.appendChild(fila);
  });
}

document.getElementById('campo-buscar-apellido').addEventListener('input', function () {
  renderizarRoster_(this.value);
});

// --- Cola y sincronización (mismo patrón que scanner/app.js, Fase 0) ---

function encolarYSincronizar_(personaId, nombre, horaMarcaIso) {
  encolarMarca({ token: estado.token, sesionId: estado.sesionId, personaId: personaId, horaMarcaIso: horaMarcaIso });
  if (estado.marcados.indexOf(personaId) === -1) estado.marcados.push(personaId);
  renderizarRoster_(document.getElementById('campo-buscar-apellido').value);
  actualizarInfoPendientes_();
  mostrarEstadoGeneral('Marca de ' + nombre + ' en cola, enviando...');
  sincronizarCola_(1000);
}

function actualizarInfoPendientes_() {
  var pendientes = listaPendientes();
  document.getElementById('pendientes-info').textContent =
    pendientes.length === 0 ? 'Todo enviado.' : pendientes.length + ' marca(s) por enviar.';
}

async function sincronizarCola_(delay) {
  var pendientes = listaPendientes();
  actualizarInfoPendientes_();
  if (pendientes.length === 0) return;

  if (delay >= 8000) {
    // El reintento con espera creciente (ver el catch de abajo) solo se
    // dispara por un error de RED (sin señal), nunca por otro agente
    // marcando a la vez — el mensaje anterior le echaba la culpa a "mucha
    // gente" cuando la causa real casi siempre es falta de conexión
    // (auditoría 24 dic 2026).
    mostrarEstadoGeneral('Sin conexión por ahora. Tu marca sigue en cola y se reintenta sola; revisa tu señal.');
  }

  var marca = pendientes[0];
  try {
    // Revisión final (auditoría 22 dic 2026): se manda estado.token (el
    // vigente ahora mismo), nunca marca.token (el que estaba al encolar).
    // Si el token de 12h vence mientras la marca sigue en cola —el
    // escenario "sin señal" que esta cola existe para resolver— con
    // marca.token esa marca (y toda la cola detrás, FIFO) quedaba
    // bloqueada para siempre, incluso después de volver a entrar: el
    // nuevo token nunca llegaba a los objetos ya guardados en
    // localStorage. Con estado.token, un re-login sí la desbloquea
    // (ver despuesDeLogin_, que ahora reintenta la cola al entrar).
    var resultado = await llamarBackend_({
      action: 'real_marcar', token: estado.token, sesion_id: marca.sesionId,
      persona_id: marca.personaId, hora_marca_iso: marca.horaMarcaIso
    });
    if (resultado.ok) {
      quitarDeLaCola(0);
      mostrarEstadoGeneral('Marca confirmada.');
      actualizarInfoPendientes_();
      sincronizarCola_(1000);
      return;
    }
    if (resultado.error === 'sin_permiso') {
      // El token venció o se cerró sesión desde otro lado: no sirve seguir
      // reintentando esta marca (ni las siguientes) hasta volver a entrar.
      // La marca se queda en la cola (no se descarta), pero nada la
      // reintenta sola: sin un login explícito en esta pestaña, estado.token
      // nunca cambia y la cola se queda esperando para siempre. El mensaje
      // anterior ("se reintenta sola después") prometía un reintento
      // automático que no existía — podía perderse una marca de asistencia
      // en silencio si el agente no volvía a entrar (auditoría 24 dic 2026).
      mostrarEstadoGeneral('Tu sesión venció. Vuelve a entrar con tu ID y clave para que la marca pendiente se envíe — no se enviará sola.');
      return;
    }
    // Un error de permiso/dato (no de red) no se resuelve reintentando:
    // sacarla de la cola para no reintentar para siempre un error real.
    quitarDeLaCola(0);
    mostrarEstadoGeneral('No se pudo registrar una marca (' + (resultado.error || 'error') + '). Avisa al coordinador.');
    actualizarInfoPendientes_();
    sincronizarCola_(1000);
    return;
  } catch (err) {
    // sin señal: reintenta con espera creciente
  }
  setTimeout(function () {
    sincronizarCola_(Math.min(delay * 2, 30000));
  }, delay);
}

// --- Cerrar sección / salir ---

document.getElementById('boton-cerrar-seccion').addEventListener('click', async function () {
  var mensaje = document.getElementById('mensaje-escaner');
  var boton = this;
  if (listaPendientes().length > 0) {
    mensaje.textContent = 'Todavía hay marcas por enviar. Espera a que terminen de enviarse antes de cerrar.';
    return;
  }
  if (!confirm('¿Cerrar esta sección? Quien no tenga marca quedará con falta (F).')) return;
  // Sin deshabilitar el botón durante el await, un segundo clic (o un toque
  // doble en el celular) antes de que responda el servidor disparaba dos
  // real_cerrar_sesion para la misma sesión (auditoría 24 dic 2026).
  boton.disabled = true;
  try {
    var resultado = await llamarBackend_({ action: 'real_cerrar_sesion', token: estado.token, sesion_id: estado.sesionId });
    if (!resultado.ok) {
      boton.disabled = false;
      mensaje.textContent = 'No se pudo cerrar la sesión.';
      return;
    }
    mostrarEstadoGeneral('Sección cerrada.');
    borrarSesionActiva_();
    detenerRefrescoMarcados_();
    mostrarVista('vista-abrir-sesion');
    boton.disabled = false;
  } catch (err) {
    boton.disabled = false;
    mensaje.textContent = 'Necesitas señal para cerrar la sección.';
  }
});

document.getElementById('boton-salir').addEventListener('click', async function () {
  detenerCamara_();
  detenerRefrescoMarcados_();
  try {
    await llamarBackend_({ action: 'real_logout', token: estado.token });
  } catch (err) {
    // sin señal: igual se borra la sesión local, PLAN GENERAL §5 ("se borran al salir")
  }
  estado.token = null;
  estado.roster = [];
  estado.marcados = [];
  localStorage.removeItem('roster_cache');
  borrarSesionActiva_();
  mostrarVista('vista-login');
});

document.addEventListener('DOMContentLoaded', function () {
  cargarConfigInicial();
  actualizarInfoPendientes_();
  sincronizarCola_(1000);
});
