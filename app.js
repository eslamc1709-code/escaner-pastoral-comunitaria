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
  roster: [], // [{personaId, nombre}], descargado con señal
  escaneoPendiente: null, // {personaId, nombre, horaMarcaIso}
  camaraActiva: false,
  stream: null
};

function endpointUrl_() {
  return localStorage.getItem('endpoint_url') || '';
}

function mostrarVista(id) {
  ['vista-config', 'vista-login', 'vista-selector', 'vista-abrir-sesion', 'vista-escaner'].forEach(function (otro) {
    document.getElementById(otro).classList.toggle('oculto', otro !== id);
  });
}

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

function cargarConfigInicial() {
  if (endpointUrl_()) {
    mostrarVista('vista-login');
  } else {
    mostrarVista('vista-config');
  }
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

  document.getElementById('encabezado-grupo-seccion').textContent =
    resultado.datos.grupo + (estado.seccionId ? ' — sección ' + estado.seccionId : ' — todo el grupo');
  var ahora = new Date();
  document.getElementById('campo-sesion-fecha').value = ahora.toISOString().slice(0, 10);
  document.getElementById('campo-sesion-hora').value =
    String(ahora.getHours()).padStart(2, '0') + ':' + String(ahora.getMinutes()).padStart(2, '0');

  await descargarListaDeSeccion_();
  mostrarVista('vista-abrir-sesion');
}

async function descargarListaDeSeccion_() {
  try {
    var resultado = await llamarBackend_({ action: 'real_lista_seccion', token: estado.token, grupo_id: estado.grupoId, seccion_id: estado.seccionId });
    if (resultado.ok) {
      estado.roster = resultado.personas;
      localStorage.setItem('roster_cache', JSON.stringify(estado.roster));
    }
  } catch (err) {
    // Sin señal en este momento: se usa la última lista guardada, si hay.
    var cache = localStorage.getItem('roster_cache');
    if (cache) estado.roster = JSON.parse(cache);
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
    estado.sesionId = resultado.sesionId;
    document.getElementById('titulo-escaner').textContent = 'Sesión ' + resultado.numero + ' — ' + titulo;
    renderizarRoster_();
    mostrarVista('vista-escaner');
    sincronizarCola_(1000);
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
    estado.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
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
  if (!estado.escaneoPendiente) {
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

async function manejarQrDetectado_(contenidoQr) {
  var horaMarcaIso = new Date().toISOString(); // instante real del escaneo, no el de la confirmación ni el del envío
  estado.escaneoPendiente = { horaMarcaIso: horaMarcaIso };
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
      estado.escaneoPendiente = null;
      return;
    }
    mostrarConfirmacion_(resultado.personaId, resultado.nombre, horaMarcaIso);
  } catch (err) {
    // Sin señal: no se puede verificar la firma del carné contra el servidor
    // todavía (el PLAN exige verificarla ahí, nunca en el celular) — se
    // avisa en vez de marcar a ciegas.
    document.getElementById('mensaje-escaner').textContent = 'Sin señal: no se pudo verificar ese carné. Reintenta o usa "Buscar por apellido".';
    estado.escaneoPendiente = null;
  }
}

function mostrarConfirmacion_(personaId, nombre, horaMarcaIso) {
  estado.escaneoPendiente = { personaId: personaId, nombre: nombre, horaMarcaIso: horaMarcaIso };
  document.getElementById('nombre-confirmar').textContent = nombre;
  document.getElementById('bloque-confirmar').classList.remove('oculto');
}

document.getElementById('boton-confirmar-marca').addEventListener('click', function () {
  if (!estado.escaneoPendiente) return;
  encolarYSincronizar_(estado.escaneoPendiente.personaId, estado.escaneoPendiente.nombre, estado.escaneoPendiente.horaMarcaIso);
  cerrarConfirmacion_();
});

document.getElementById('boton-cancelar-marca').addEventListener('click', cerrarConfirmacion_);

function cerrarConfirmacion_() {
  estado.escaneoPendiente = null;
  document.getElementById('bloque-confirmar').classList.add('oculto');
}

// --- Buscar por apellido (carné olvidado o perdido, PLAN GENERAL §5) ---

function renderizarRoster_(filtro) {
  var contenedor = document.getElementById('lista-pendientes-roster');
  contenedor.innerHTML = '';
  var lista = estado.roster.filter(function (p) {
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
    mostrarEstadoGeneral('Hay mucha gente marcando a la vez. Tu marca sigue en cola, espera unos minutos.');
  }

  var marca = pendientes[0];
  try {
    var resultado = await llamarBackend_({
      action: 'real_marcar', token: marca.token, sesion_id: marca.sesionId,
      persona_id: marca.personaId, hora_marca_iso: marca.horaMarcaIso
    });
    if (resultado.ok) {
      quitarDeLaCola(0);
      mostrarEstadoGeneral('Marca confirmada.');
      actualizarInfoPendientes_();
      sincronizarCola_(1000);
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
  if (listaPendientes().length > 0) {
    mensaje.textContent = 'Todavía hay marcas por enviar. Espera a que terminen de enviarse antes de cerrar.';
    return;
  }
  if (!confirm('¿Cerrar esta sección? Quien no tenga marca quedará con falta (F).')) return;
  try {
    var resultado = await llamarBackend_({ action: 'real_cerrar_sesion', token: estado.token, sesion_id: estado.sesionId });
    if (!resultado.ok) {
      mensaje.textContent = 'No se pudo cerrar la sesión.';
      return;
    }
    mostrarEstadoGeneral('Sección cerrada.');
    mostrarVista('vista-abrir-sesion');
  } catch (err) {
    mensaje.textContent = 'Necesitas señal para cerrar la sección.';
  }
});

document.getElementById('boton-salir').addEventListener('click', async function () {
  detenerCamara_();
  try {
    await llamarBackend_({ action: 'real_logout', token: estado.token });
  } catch (err) {
    // sin señal: igual se borra la sesión local, PLAN GENERAL §5 ("se borran al salir")
  }
  estado.token = null;
  estado.roster = [];
  localStorage.removeItem('roster_cache');
  mostrarVista('vista-login');
});

document.addEventListener('DOMContentLoaded', function () {
  cargarConfigInicial();
  actualizarInfoPendientes_();
  sincronizarCola_(1000);
});
