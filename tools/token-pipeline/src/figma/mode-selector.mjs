function requiredModeId(modeId, role) {
  if (typeof modeId !== "string" || modeId.length === 0) {
    throw new Error(`A configured ${role} mode ID is required.`);
  }
}

export function selectCandidateModes(
  collection,
  lightModeId,
  darkModeId,
  variables = collection.variables
) {
  requiredModeId(lightModeId, "light");
  requiredModeId(darkModeId, "dark");
  if (lightModeId === darkModeId) {
    throw new Error("Light and dark mode IDs must be different.");
  }

  const light = collection.modes.find((mode) => mode.id === lightModeId);
  if (!light) {
    throw new Error(
      `Configured light mode ID is absent from collection ${collection.id}.`
    );
  }

  const dark = collection.modes.find((mode) => mode.id === darkModeId);
  if (!dark) {
    throw new Error(
      `Configured dark mode ID is absent from collection ${collection.id}.`
    );
  }

  for (const variable of variables) {
    if (!Object.hasOwn(variable.valuesByMode, lightModeId)) {
      throw new Error(
        `Variable ${variable.id} lacks its required light mode value.`
      );
    }
    if (!Object.hasOwn(variable.valuesByMode, darkModeId)) {
      throw new Error(
        `Variable ${variable.id} lacks its required dark mode value.`
      );
    }
  }

  return {
    light: { id: light.id, name: light.name },
    dark: { id: dark.id, name: dark.name }
  };
}

export function resolveModeIdByName(collection, modeName) {
  if (typeof modeName !== "string") {
    throw new Error("A mode name is required for explicit setup lookup.");
  }

  const matches = collection.modes.filter((mode) => mode.name === modeName);
  if (matches.length !== 1) {
    throw new Error(
      `Mode name lookup must match exactly one mode in collection ${collection.id}.`
    );
  }
  return matches[0].id;
}
