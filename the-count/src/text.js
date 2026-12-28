// Everything the player reads, in both languages. The voice has its own: see voices.js.
const T = {
  loading: ['Cargando…', 'Loading…'],
  failed: ['No se ha podido cargar el juego. Recarga la página.', 'The game could not be loaded. Reload the page.'],
  noGraphics: ['Tu navegador no puede mostrar gráficos 3D. Prueba con Chrome, Edge o Firefox en un ordenador.', 'Your browser cannot show 3D graphics. Try Chrome, Edge or Firefox on a computer.'],
  lost: ['Se ha perdido la imagen. Recarga la página.', 'The picture has been lost. Reload the page.'],
  title: ['La cuenta', 'The Count'],
  headphones: ['Ponte los cascos. Apaga la luz.', 'Put your headphones on. Turn off the light.'],
  play: ['Jugar', 'Play'],
  resume: ['Seguir', 'Resume'],
  again: ['Volver a jugar', 'Play again'],
  won: ['Primera ronda.', 'Round one.'],
  lightsOn: ['Ya puedes encender la luz.', 'You can turn the light on now.'],
  caught: ['Te ha visto.', 'It saw you.'],
  credits: ['Créditos y licencias', 'Credits and licences'],
  settings: ['Ajustes', 'Settings'],
  back: ['Volver', 'Back'],
  quit: ['Salir al inicio', 'Quit to title'],
  hintButton: ['Pista', 'Hint'],
  language: ['Idioma', 'Language'],
  quality: ['Calidad', 'Quality'],
  high: ['Alta', 'High'],
  low: ['Baja', 'Low'],
  volume: ['Volumen', 'Volume'],
  brightness: ['Brillo', 'Brightness'],
  mouse: ['Sensibilidad del ratón', 'Mouse sensitivity'],
  keys: ['WASD  andar  ·  MAYÚS  correr  ·  E  usar  ·  H  pista  ·  ESC  pausa', 'WASD  walk  ·  SHIFT  run  ·  E  use  ·  H  hint  ·  ESC  pause'],
  move: ['WASD  andar', 'WASD  walk'],
  hintKey: ['H  pista', 'H  hint'],

  // what the player thinks
  counting: ['Alguien está contando.', 'Someone is counting.'],
  hideSoon: ['Queda poco. Hay que esconderse.', 'Not long now. I have to hide.'],
  yardLocked: ['Cerrada con llave. La cuenta viene del patio.', 'Locked. The counting comes from the courtyard.'],
  yardWait: ['Está ahí fuera. Cuando deje de contar.', 'It’s out there. Once it stops counting.'],
  gotKey: ['Una llave. En la etiqueta pone «Patio».', 'A key. The tag says “Patio”: the courtyard.'],
  empty: ['Vacío.', 'Empty.'],
  goneBy: ['Ha pasado de largo. Si corro, me oirá.', 'It went past. If I run, it will hear me.'],
  touch: ['El pilar de la luz. Si lo toco, estoy a salvo.', 'The pillar with the light. If I touch it, I am safe.'],
  countsAgain: ['Vuelve a contar.', 'It’s counting again.'],

  // what a key does
  use: ['E', 'E'],
  open: ['Abrir', 'Open'],
  lift: ['Levantar la tapa', 'Lift the lid'],
  take: ['Coger la llave', 'Take the key'],
  read: ['Mirar', 'Look'],
  hide: ['Esconderse', 'Hide'],
  leave: ['Salir', 'Get out'],
  touchIt: ['Tocar', 'Touch'],
  close: ['Dejarlo', 'Put it down'],

  // written in the school
  board: ['Le toca contar a…', 'Whose turn to count'],
  sheet: ['Clase de 3.º B', 'Class 3 B'],
  sheetBoard: ['pizarra', 'blackboard'],
  scratched: ['te\ntoca', 'your\nturn'],

  // hints: each press says a little more
  hintDoor: [['Hay una puerta abierta en el pasillo, a la derecha.'], ['One door along the corridor is open, on the right.']],
  hintBoard: [['Hay algo escrito en la pizarra.', 'Solo hay un nombre sin tachar.'], ['Something is written on the blackboard.', 'Only one name is not struck out.']],
  hintSheet: [['¿Dónde se sentaba Vidal?', 'Hay una hoja en la mesa del profesor.'], ['Where did Vidal sit?', 'There is a sheet of paper on the teacher’s desk.']],
  hintDesk: [['Busca el pupitre de Vidal.', 'Segunda fila desde la pizarra, tercero por la izquierda.'], ['Find Vidal’s desk.', 'Second row from the board, third from the left.']],
  hintHide: [['Escóndete antes de que acabe la cuenta.', 'En el armario del aula.'], ['Hide before the count ends.', 'In the classroom wardrobe.']],
  hintWait: [['Espera. Escucha por dónde va.'], ['Wait. Listen to where it goes.']],
  hintGo: [['Ahora, mientras busca en otra sala.', 'Sal al patio y toca el pilar de la luz, el del centro.'], ['Now, while it searches another room.', 'Get out to the courtyard and touch the pillar with the light, in the middle.']],
  hintRun: [['Corre al pilar de la luz, en el centro del patio.'], ['Run to the pillar with the light, in the middle of the courtyard.']],
};

export const LANGS = ['es', 'en'];
let lang = 0;
export const language = () => LANGS[lang];
export function speak(l) { lang = Math.max(0, LANGS.indexOf(l)); document.documentElement.lang = language(); }
export function t(k) { const x = T[k]; if (!x) throw Error(`no text for ${k}`); return x[lang]; }
