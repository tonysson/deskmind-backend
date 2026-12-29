import { describe, expect, it } from "vitest";
import { inventedMenus } from "../../src/policies/invented-menus.js";

const docs = ["1. Menu Ventes > Factures > Nouvelle facture.", "Dans **Paramètres > Facturation électronique**, activez l'option."];

describe("les menus inventés (9.4a)", () => {
  it.each([
    ["Ouvrez Paramètres > Facturation électronique puis cliquez.", []],
    ["Ouvrez « Ventes » > « Factures ».", []],
    ["Un logo > 2 Mo fait échouer l'export.", []],
    ["> Bonjour,\n> merci.", []],
    ["Analyse : voir Paramètres > À propos.\nBrouillon pour le client : bonjour.", []], // le client ne lit pas l'analyse
    ["La version est dans Paramètres > À propos.", ["à propos"]],
    ["Allez dans **Paramètres → Historique** des envois.", ["historique"]],
  ])("%s", (draft, expected) => expect(inventedMenus(draft, docs)).toEqual(expected));
});
