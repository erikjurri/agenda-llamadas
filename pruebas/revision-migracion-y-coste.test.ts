// Revisión: la migración en un Postgres con los papeles de Supabase, dos veces, y el coste de calcular las horas.
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { libresPorHora, porDias, type Horario } from "../supabase/functions/_compartido/disponibilidad.ts";

const MIGRACION_1 = readFileSync(new URL("../supabase/migrations/20261204000000_agenda.sql", import.meta.url), "utf8");
const MIGRACION_2 = readFileSync(new URL("../supabase/migrations/20261206000000_arreglos_revision.sql", import.meta.url), "utf8");
const MIGRACION_3 = readFileSync(new URL("../supabase/migrations/20261222000000_arreglos_diciembre.sql", import.meta.url), "utf8");
const MIGRACION_4 = readFileSync(new URL("../supabase/migrations/20261231000000_arreglos_mucha_gente.sql", import.meta.url), "utf8");

describe("revisión de la migración", () => {
  it("con los papeles y los permisos por defecto de Supabase, dos veces seguidas", async () => {
    const pg = new PGlite();
    await pg.exec(`
      create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
      grant usage on schema public to anon, authenticated, service_role;
      alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
      alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
      alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
      create publication supabase_realtime;
    `);
    // Dos pasadas completas (1, 2, 3, 4, 2, 3, 4): tiene que poder ejecutarse otra vez sin romperse.
    for (const m of [MIGRACION_1, MIGRACION_2, MIGRACION_3, MIGRACION_4, MIGRACION_2, MIGRACION_3, MIGRACION_4]) await pg.exec(m);
    const pub = await pg.query("select tablename from pg_publication_tables where pubname = 'supabase_realtime'");
    expect(pub.rows).toEqual([{ tablename: "agenda_pulso" }]);
    // anon no lee reservas ni llama funciones; sí lee el pulso.
    const prueba = async (rol: string, sql: string) => {
      try {
        await pg.exec(`set role ${rol}; ${sql}; reset role;`);
        return "ok";
      } catch (e) {
        await pg.exec("reset role");
        return (e as Error).message;
      }
    };
    expect(await prueba("anon", "select * from public.agenda_reservas")).toMatch(/permission denied/);
    expect(await prueba("authenticated", "select public.agenda_panel('{}'::jsonb)")).toMatch(/permission denied/);
    expect(await prueba("anon", "select public.agenda_datos('{\"slug\":\"x\"}'::jsonb)")).toMatch(/permission denied/);
    expect(await prueba("anon", "select * from public.agenda_pulso")).toBe("ok");
    expect(await prueba("anon", "insert into public.agenda_pulso (tabla) values ('x')")).toMatch(/permission denied/);
    expect(await prueba("service_role", "select public.agenda_panel('{}'::jsonb)")).toBe("ok");
    for (const rol of ["anon", "authenticated"]) {
      expect(await prueba(rol, "select * from public.agenda_claves")).toMatch(/permission denied/);
      expect(await prueba(rol, "select * from public.agenda_eventos_por_borrar")).toMatch(/permission denied/);
      for (const f of ["agenda_cola_clave", "agenda_evento_sobrante_apuntar", "agenda_evento_sobrante_borrado", "agenda_eventos_sobrantes_tomar", "agenda_reservas_a_medias", "agenda_ajustes_guardar"]) {
        expect(await prueba(rol, `select public.${f}('{}'::jsonb)`)).toMatch(/permission denied/);
      }
    }
    // Lo de enero: las tablas, el número de versión y cada función nueva, solo para el servidor.
    for (const rol of ["anon", "authenticated"]) {
      for (const t of ["agenda_cola", "agenda_calendarios_leidos"]) expect(await prueba(rol, `select * from public.${t}`)).toMatch(/permission denied/);
      expect(await prueba(rol, "select nextval('public.agenda_version')")).toMatch(/permission denied/);
      for (const f of ["agenda_cola_turno", "agenda_cola_soltar", "agenda_cola_apuntar", "agenda_cola_llave", "agenda_correos_devolver", "agenda_correos_liberar", "agenda_calendarios_por_leer", "agenda_calendario_leido", "agenda_evento_dias", "agenda_salud"]) {
        expect(await prueba(rol, `select public.${f}('{}'::jsonb)`)).toMatch(/permission denied/);
      }
      for (const f of ["agenda_hay_trabajo", "agenda_faltas", "agenda_horas_cambian"]) expect(await prueba(rol, `select public.${f}()`)).toMatch(/permission denied/);
    }
    for (const f of ["agenda_cola_llave", "agenda_calendarios_por_leer", "agenda_salud"]) expect(await prueba("service_role", `select public.${f}('{}'::jsonb)`)).toBe("ok");
    expect(await prueba("service_role", "select public.agenda_hay_trabajo()")).toBe("ok");
    // Ninguna función de la agenda se queda abierta para quien no es el servidor.
    const abiertas = await pg.query("select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'agenda%' and has_function_privilege('anon', p.oid, 'execute')");
    expect(abiertas.rows).toEqual([]);
    expect(await prueba("service_role", "select public.agenda_eventos_sobrantes_tomar('{}'::jsonb)")).toBe("ok");
    expect(await prueba("service_role", "select public.agenda_reservas_a_medias('{}'::jsonb)")).toBe("ok");
    // La secuencia del pulso queda con los permisos por defecto para anon.
    // Una función agenda_* ajena conserva sus permisos aunque se vuelva a ejecutar la migración.
    await pg.exec("create function public.agenda_mia() returns int language sql as 'select 1'; grant execute on function public.agenda_mia() to anon;");
    await pg.exec(MIGRACION_1);
    await pg.exec(MIGRACION_2);
    await pg.exec(MIGRACION_3);
    await pg.exec(MIGRACION_4);
    expect(await prueba("anon", "select public.agenda_mia()")).toBe("ok");
  });
});

describe("revisión del coste de las horas", () => {
  it("365 días, cada 5 minutos, 6 personas", () => {
    const semana = [1, 2, 3, 4, 5, 6, 7].map((dia) => ({ dia, franjas: [{ desde: "00:00", hasta: "24:00" }] }));
    const equipo: Horario[] = Array.from({ length: 6 }, (_, i) => ({ closer_id: `c${i}`, zona: i % 2 ? "America/Bogota" : "Europe/Madrid", semana, fechas: [], tope_dia: 5 }));
    const reglas = { id: "e", zona: "Europe/Madrid", minutos: 30, intervalo: 5, antelacion_minutos: 0, dias_vista: 365, margen_antes: 0, margen_despues: 0, tope_dia: 40 };
    const t0 = performance.now();
    const libres = libresPorHora(reglas, new Date("2026-12-07T07:00:00Z"), equipo, new Map(), []);
    const dias = porDias(libres, "Europe/Madrid");
    const ms = performance.now() - t0;
    expect(libres.size).toBeGreaterThan(100000);
    expect(dias.length).toBeGreaterThan(300);
    // Antes pasaba de 11 s; con margen para un ordenador cargado.
    expect(ms).toBeLessThan(5000);
  });
});
