// Cola de marcas pendientes de enviar, persistida en localStorage para que
// sobreviva a cerrar la app o quedarse sin señal (PLAN GENERAL §5: "El
// celular las guarda hasta confirmar el envío; si no hay confirmación,
// siguen en la cola"). Mismo mecanismo simple que scanner/queue.js (Fase 0,
// ya probado bajo carga): este archivo es una copia propia de
// scanner-real/, para que la PWA real no dependa de la carpeta de prueba.
var CLAVE_COLA_ = 'cola_marcas_real';

function leerCola_() {
  var json = localStorage.getItem(CLAVE_COLA_);
  return json ? JSON.parse(json) : [];
}

function guardarCola_(cola) {
  localStorage.setItem(CLAVE_COLA_, JSON.stringify(cola));
}

function encolarMarca(marca) {
  var cola = leerCola_();
  cola.push(marca);
  guardarCola_(cola);
}

function listaPendientes() {
  return leerCola_();
}

function quitarDeLaCola(indice) {
  var cola = leerCola_();
  cola.splice(indice, 1);
  guardarCola_(cola);
}

if (typeof module !== 'undefined') {
  module.exports = { encolarMarca, listaPendientes, quitarDeLaCola };
}
