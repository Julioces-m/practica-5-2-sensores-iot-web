export const GESTURES = {
  forward: 'Inclinar hacia delante', back: 'Inclinar hacia atrás',
  left: 'Inclinar a la izquierda', right: 'Inclinar a la derecha',
  rotateLeft: 'Girar a la izquierda', rotateRight: 'Girar a la derecha',
  diagonalLeft: 'Inclinar en diagonal izquierda', diagonalRight: 'Inclinar en diagonal derecha',
  shakeSide: 'Sacudir de lado a lado', shakeUp: 'Sacudir arriba y abajo',
};

export const defaults = {
  forward: [1, 'AVANZAR'], back: [2, 'RETROCEDER'], left: [3, 'GIRAR_IZQUIERDA'],
  right: [4, 'GIRAR_DERECHA'], rotateLeft: [7, 'ABRIR_PALA'], rotateRight: [8, 'CERRAR_PALA'],
  diagonalLeft: [5, 'SUBIR_BRAZO'], diagonalRight: [6, 'BAJAR_BRAZO'],
  shakeSide: [9, 'LUZ'], shakeUp: [10, 'SONIDO'],
};

export const wrapAngle = angle => ((angle + 180) % 360 + 360) % 360 - 180;
export const relative = (sample, neutral) => ({
  pitch: wrapAngle(sample.pitch - neutral.pitch),
  roll: wrapAngle(sample.roll - neutral.roll),
  yaw: wrapAngle(sample.yaw - neutral.yaw),
});

export function calibrate(samples) {
  if (samples.length < 4 || samples.at(-1).time - samples[0].time < 250) return null;
  const reference = samples[0];
  const pose = {};
  for (const key of ['pitch', 'roll', 'yaw']) {
    const offsets = samples.map(sample => wrapAngle(sample[key] - reference[key]));
    if (Math.max(...offsets) - Math.min(...offsets) > 7) return null;
    pose[key] = wrapAngle(reference[key] + offsets.reduce((sum, n) => sum + n, 0) / offsets.length);
  }
  return pose;
}

export function classify({ pitch, roll, yaw }, shake = null) {
  if ([pitch, roll, yaw].some(value => !Number.isFinite(value))) return null;
  if (Math.abs(pitch) < 10 && Math.abs(roll) < 10 && Math.abs(yaw) < 12) {
    if (shake?.x > 12 && shake.x > shake.y * 1.4 && shake.x > shake.z * 1.4) return 'shakeSide';
    if (shake?.y > 12 && shake.y > shake.x * 1.4 && shake.y > shake.z * 1.4) return 'shakeUp';
    return !shake || Math.max(shake.x, shake.y, shake.z) < 4 ? 'neutral' : null;
  }
  if (Math.abs(yaw) > 26 && Math.abs(pitch) < 13 && Math.abs(roll) < 13) {
    return yaw > 0 ? 'rotateLeft' : 'rotateRight';
  }
  if (Math.abs(yaw) >= 20) return null;
  if (pitch > 20 && Math.abs(roll) > 20) return roll < 0 ? 'diagonalLeft' : 'diagonalRight';
  if (Math.abs(pitch) > 21 && Math.abs(roll) < 13) return pitch > 0 ? 'forward' : 'back';
  if (Math.abs(roll) > 21 && Math.abs(pitch) < 13) return roll > 0 ? 'right' : 'left';
  return null;
}

export class GestureFilter {
  constructor() { this.reset(); }
  reset() {
    this.candidate = null;
    this.since = 0;
    this.armed = false;
    this.shakeSince = null;
    this.lastShakeId = null;
    this.shakeCount = 0;
  }
  update(gesture, now, sampleId) {
    if (gesture !== this.candidate) {
      this.candidate = gesture;
      this.since = now;
      this.shakeSince = null;
      this.lastShakeId = null;
      this.shakeCount = 0;
    }
    if (gesture === 'neutral') {
      if (now - this.since >= 200) this.armed = true;
      return null;
    }
    if (!gesture || !this.armed) return null;
    if (gesture.startsWith('shake')) {
      if (sampleId === this.lastShakeId) return null;
      this.lastShakeId = sampleId;
      this.shakeSince ??= now;
      this.shakeCount++;
      if (this.shakeCount < 2 || now - this.shakeSince < 12) return null;
    } else if (now - this.since < 170) return null;
    this.armed = false;
    return gesture;
  }
}
