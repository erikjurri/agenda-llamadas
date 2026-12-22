// La agenda de llamadas, para importar desde tu web:
//   import { ReservaLlamada, GestionarReserva, PanelAgenda } from "@/agenda";
//   import "@/agenda/agenda.css";
export { ReservaLlamada, type PropsReserva, type DatosIniciales } from "./ReservaLlamada.tsx";
export { GestionarReserva, type PropsGestionar } from "./GestionarReserva.tsx";
export { PanelAgenda, type PropsPanel } from "./panel/PanelAgenda.tsx";
export { crearApi, type AgendaApi, type Confirmacion, type OpcionesApi } from "./api.ts";
export { escucharCambios, usarPulso, type FuentePulso } from "./pulso.ts";
export { TEXTOS, type Textos } from "./textos.ts";
