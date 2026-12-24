/**
 * PIN local del escáner: capa de conveniencia por DISPOSITIVO (vive en el
 * localStorage de ese celular, igual que la sesión y la cola que protege).
 * Nunca se manda al servidor y nunca sustituye la clave real de la persona
 * (el login real sigue siendo ID+clave contra el servidor, ver app.js). Su
 * único objetivo: que alguien que solo toma el celular desbloqueado (sin
 * saber el PIN) no vea de inmediato el grupo/sección/roster de la sesión
 * guardada ni pueda marcar asistencia de inmediato.
 *
 * Protección honesta, no criptográfica: el hash vive en el mismo
 * localStorage que protege, así que no resiste a quien además sabe leer ese
 * almacenamiento con herramientas técnicas — el modelo de amenaza real es
 * "alguien encontró u tomó el celular en la mano", no un atacante remoto.
 * Copia propia de scanner-real/ (mismo patrón que queue.js): la PWA real no
 * depende de logica/ ni de ninguna otra carpeta del proyecto de Apps Script.
 */
var PIN_LOCAL_MAX_INTENTOS = 5;

function pinLocalFormatoValido(pin) {
  return typeof pin === 'string' && /^[0-9]{4}$/.test(pin);
}

// Hash simple y determinista — no es criptográfico a propósito (ver
// cabecera): alcanza para no guardar el PIN en texto plano sin pretender
// una seguridad que esta capa nunca tuvo como objetivo.
function pinLocalHash(pin) {
  var texto = String(pin);
  var hash = 0;
  for (var i = 0; i < texto.length; i++) {
    hash = ((hash << 5) - hash + texto.charCodeAt(i)) | 0;
  }
  return 'h' + hash;
}

function pinLocalVerificar(hashGuardado, pinIngresado) {
  return pinLocalFormatoValido(pinIngresado) && pinLocalHash(pinIngresado) === hashGuardado;
}

function pinLocalDebeBloquear(intentosFallidos) {
  return intentosFallidos >= PIN_LOCAL_MAX_INTENTOS;
}

if (typeof module !== 'undefined') {
  module.exports = {
    PIN_LOCAL_MAX_INTENTOS: PIN_LOCAL_MAX_INTENTOS,
    pinLocalFormatoValido: pinLocalFormatoValido,
    pinLocalHash: pinLocalHash,
    pinLocalVerificar: pinLocalVerificar,
    pinLocalDebeBloquear: pinLocalDebeBloquear
  };
}
