// Obtiene el nombre de la librería desde el componente
function getLibraryName(mainComponent) {
  try {
    // Intentar obtener desde el nombre del componente (primera opción)
    if (mainComponent.name) {
      // Si el nombre tiene un "/" podría contener info de librería
      var nameParts = mainComponent.name.split('/');
      if (nameParts.length > 1) {
        return nameParts[0]; // Ej: "Button/Primary" → "Button"
      }
    }

    // Intentar traversal seguro con límite
    var current = mainComponent;
    var iterations = 0;
    while (current && current.parent && iterations < 10) {
      current = current.parent;
      iterations++;
    }
    if (current && current.name) {
      return current.name;
    }
  } catch (e) {
    // Silenciar errores de traversal
  }
  return 'Librería externa';
}

// Detecta componentes desconectados (fueron instancias pero se desvincularon)
function isDetachedComponent(node) {
  try {
    // INSTANCE nodes que perdieron su mainComponent pero tienen propiedades de instancia
    return node.type === 'INSTANCE' && node.mainComponent === null;
  } catch (e) {}
  return false;
}

// Detecta componentes rotos (mainComponent devuelve null/error)
function isBrokenComponent(node) {
  try {
    if (node.type !== 'INSTANCE') return false;
    // Intentar acceder al main component - si devuelve null, está roto
    return node.mainComponent === null;
  } catch (e) {}
  return false;
}

// Detecta frames/componentes custom que deberían ser componentes
function isCustomComponent(node) {
  if (node.type === 'INSTANCE') return false; // INSTANCES no cuentan como custom

  try {
    // Frame con estructura de componente
    if ((node.type === 'FRAME' || node.type === 'COMPONENT') && node.layoutMode) {
      // Frame con auto-layout = probable componente
      return true;
    }

    // Buscar por nombre patterns comunes de componentes
    var componentPatterns = ['button', 'input', 'card', 'modal', 'dialog', 'badge', 'chip', 'tag', 'icon', 'avatar', 'toggle'];
    var lowerName = node.name.toLowerCase();
    for (var i = 0; i < componentPatterns.length; i++) {
      if (lowerName.includes(componentPatterns[i])) {
        return true;
      }
    }
  } catch (e) {}
  return false;
}

figma.ui.onmessage = async (msg) => {
  console.log('code.js received:', msg.type);

  if (msg.type === 'get-libraries') {
    try {
      const allNodes = figma.currentPage.findAllWithCriteria({ types: ['INSTANCE'] });

      if (!allNodes || allNodes.length === 0) {
        figma.ui.postMessage({
          type: 'error',
          message: 'No hay instancias de componentes en esta página. Asegúrate de tener componentes de librerías agregados.',
        });
        return;
      }

      const libraryMap = {};
      let processedCount = 0;

      for (const node of allNodes) {
        try {
          const main = await node.getMainComponentAsync();
          if (main && main.remote) {
            processedCount++;
            const libKey = main.key;
            const libraryName = getLibraryName(main);

            if (!libraryMap[libKey]) {
              libraryMap[libKey] = {
                name: main.name,
                key: libKey,
                count: 0,
                libraryName: libraryName,
              };
            }
            libraryMap[libKey].count++;
          }
        } catch (nodeErr) {
          // Continuar con el siguiente nodo
          continue;
        }
      }

      const components = Object.values(libraryMap);

      if (components.length === 0 && allNodes.length > 0) {
        figma.ui.postMessage({
          type: 'error',
          message: `Se encontraron ${allNodes.length} instancias, pero ninguna es de una librería vinculada. Verifica que estén vinculadas a bibliotecas.`,
        });
        return;
      }

      if (components.length === 0) {
        figma.ui.postMessage({
          type: 'error',
          message: 'No se encontraron componentes de biblioteca en esta página.',
        });
        return;
      }

      const response = {
        type: 'libraries-data',
        components: components,
        totalInstances: allNodes.length,
      };
      console.log('Sending libraries-data:', response);
      figma.ui.postMessage(response);
    } catch (err) {
      console.log('Error in get-libraries:', err);
      const errorMsg = {
        type: 'error',
        message: 'Error al escanear: ' + (err.message || 'Error desconocido'),
      };
      console.log('Sending error:', errorMsg);
      figma.ui.postMessage(errorMsg);
    }
  }

  if (msg.type === 'analyze') {
    try {
      const selectedLibraries = msg.selectedLibraries; // array de libraryNames
      const allNodes = figma.currentPage.findAllWithCriteria({ types: ['INSTANCE'] });

      let reuseCount = 0;
      const componentMap = {};

      for (const node of allNodes) {
        const main = await node.getMainComponentAsync();
        if (main && main.remote) {
          const libraryName = getLibraryName(main);
          if (selectedLibraries.includes(libraryName)) {
            reuseCount++;
            const key = main.key;
            if (!componentMap[key]) {
              componentMap[key] = {
                name: main.name,
                count: 0,
                libraryName: libraryName,
              };
            }
            componentMap[key].count++;
          }
        }
      }

      const percentage = allNodes.length > 0
        ? ((reuseCount / allNodes.length) * 100).toFixed(1)
        : 0;

      figma.ui.postMessage({
        type: 'analysis-result',
        percentage,
        components: Object.values(componentMap),
        total: allNodes.length,
        reused: reuseCount,
      });
    } catch (err) {
      figma.ui.postMessage({
        type: 'error',
        message: 'Error al analizar: ' + err.message,
      });
    }
  }

  if (msg.type === 'get-full-audit') {
    try {
      const selectedLibraries = msg.selectedLibraries || [];
      const allNodes = figma.currentPage.findAllWithCriteria({ types: ['INSTANCE'] });

      let linked = 0;
      let detached = 0;
      let broken = 0;
      let custom = 0;

      const libraryBreakdown = {}; // Desglose de linked por librería

      // Escanear todas las instancias
      for (const node of allNodes) {
        const main = await node.getMainComponentAsync();

        if (main && main.remote) {
          // Componente de librería vinculado correctamente
          linked++;
          const libraryName = getLibraryName(main);
          if (selectedLibraries.length === 0 || selectedLibraries.includes(libraryName)) {
            if (!libraryBreakdown[libraryName]) {
              libraryBreakdown[libraryName] = 0;
            }
            libraryBreakdown[libraryName]++;
          }
        } else if (isDetachedComponent(node)) {
          // Fue instancia pero se desvinculó
          detached++;
        } else if (isBrokenComponent(node)) {
          // Link roto
          broken++;
        }
      }

      // Buscar custom components (frames con estructura de componente)
      const allFrames = figma.currentPage.findAllWithCriteria({ types: ['FRAME', 'COMPONENT'] });
      for (const frame of allFrames) {
        if (isCustomComponent(frame)) {
          custom++;
        }
      }

      // Calcular métricas
      const total = linked + detached + broken + custom;
      const reusePercentage = total > 0 ? ((linked / total) * 100).toFixed(1) : 0;

      // Estimación de ahorro (horas)
      const designHoursSaved = (linked * 0.5).toFixed(1);
      const developmentHoursSaved = (linked * 1).toFixed(1);
      const totalHoursSaved = (linked * 1.5).toFixed(1);

      figma.ui.postMessage({
        type: 'full-audit-result',
        summary: {
          linked: linked,
          detached: detached,
          broken: broken,
          custom: custom,
          total: total,
          reusePercentage: reusePercentage,
        },
        savingsEstimate: {
          designHours: designHoursSaved,
          developmentHours: developmentHoursSaved,
          totalHours: totalHoursSaved,
        },
        libraryBreakdown: libraryBreakdown,
        totalInstances: allNodes.length,
      });
    } catch (err) {
      figma.ui.postMessage({
        type: 'error',
        message: 'Error en auditoría completa: ' + err.message,
      });
    }
  }

  if (msg.type === 'generate-component') {
    generateComponentWithAI(msg.prompt, msg.apiKey, msg.libraries);
  }

  if (msg.type === 'generate-interface') {
    generateInterfaceWithAI(msg.prompt, msg.apiKey, msg.libraries);
  }

  if (msg.type === 'close') figma.closePlugin();
};

// Llama a Claude AI para generar especificación de componente
async function generateComponentWithAI(prompt, apiKey, libraries) {
  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: 'claude-opus-4-1',
        max_tokens: 2048,
        messages: [
          {
            role: 'user',
            content: `Eres un diseñador UI/UX experto en Figma. Tienes acceso a estas librerías de componentes: ${libraries}.

El usuario solicita crear el siguiente componente:
"${prompt}"

Responde ÚNICAMENTE con un JSON válido (sin markdown, sin explicaciones) con esta estructura exacta:
{
  "name": "nombre del componente",
  "description": "descripción breve",
  "width": 200,
  "height": 100,
  "backgroundColor": "#FFFFFF",
  "frames": [
    {
      "name": "default",
      "description": "estado default",
      "children": [
        {
          "type": "text",
          "content": "Button",
          "x": 10,
          "y": 10,
          "width": 100,
          "height": 40,
          "fontSize": 14,
          "fill": "#000000"
        }
      ]
    }
  ],
  "variants": [
    {
      "name": "hover",
      "properties": {
        "backgroundColor": "#F5F5F5"
      }
    }
  ]
}`,
          }
        ]
      }),
    });

    if (!response.ok) {
      throw new Error(`API Error: ${response.statusText}`);
    }

    const data = await response.json();
    const content = data.content[0].text;

    // Parse JSON response
    const componentSpec = JSON.parse(content);

    // Crear el componente en Figma
    createComponentInFigma(componentSpec);

    figma.ui.postMessage({
      type: 'generation-complete',
      success: true,
      message: `Componente "${componentSpec.name}" creado exitosamente`,
    });
  } catch (err) {
    figma.ui.postMessage({
      type: 'generation-error',
      error: err.message || 'Error desconocido al generar componente',
    });
  }
}

// Llama a Claude AI para generar especificación de interfaz
async function generateInterfaceWithAI(prompt, apiKey, libraries) {
  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: 'claude-opus-4-1',
        max_tokens: 4096,
        messages: [
          {
            role: 'user',
            content: `Eres un diseñador UI/UX experto en Figma. Tienes acceso a estas librerías de componentes: ${libraries}.

El usuario solicita crear la siguiente interfaz:
"${prompt}"

Responde ÚNICAMENTE con un JSON válido (sin markdown, sin explicaciones) que describa la estructura de la pantalla:
{
  "name": "nombre de la interfaz",
  "width": 375,
  "height": 812,
  "description": "descripción breve",
  "sections": [
    {
      "name": "header",
      "y": 0,
      "height": 60,
      "backgroundColor": "#FFFFFF",
      "elements": [
        {
          "type": "text",
          "content": "Login",
          "x": 20,
          "y": 15,
          "width": 200,
          "height": 30,
          "fontSize": 24,
          "fontWeight": "bold"
        }
      ]
    }
  ],
  "usesComponents": ["Button", "Input", "Card"]
}`,
          }
        ]
      }),
    });

    if (!response.ok) {
      throw new Error(`API Error: ${response.statusText}`);
    }

    const data = await response.json();
    const content = data.content[0].text;

    // Parse JSON response
    const interfaceSpec = JSON.parse(content);

    // Crear la interfaz en Figma
    createInterfaceInFigma(interfaceSpec);

    figma.ui.postMessage({
      type: 'generation-complete',
      success: true,
      message: `Interfaz "${interfaceSpec.name}" creada exitosamente`,
    });
  } catch (err) {
    figma.ui.postMessage({
      type: 'generation-error',
      error: err.message || 'Error desconocido al generar interfaz',
    });
  }
}

// Crea un componente en Figma basado en la especificación
function createComponentInFigma(spec) {
  const frame = figma.createFrame();
  frame.name = spec.name;
  frame.resize(spec.width || 200, spec.height || 100);

  if (spec.backgroundColor) {
    frame.fills = [{
      type: 'SOLID',
      color: hexToRgb(spec.backgroundColor),
    }];
  }

  // Crear el frame default como base
  if (spec.frames && spec.frames.length > 0) {
    const defaultFrame = spec.frames[0];
    if (defaultFrame.children) {
      for (const child of defaultFrame.children) {
        if (child.type === 'text') {
          const text = figma.createText();
          text.characters = child.content;
          text.x = child.x || 0;
          text.y = child.y || 0;
          text.resize(child.width || 100, child.height || 40);
          if (child.fontSize) text.fontSize = child.fontSize;
          if (child.fill) {
            text.fills = [{
              type: 'SOLID',
              color: hexToRgb(child.fill),
            }];
          }
          frame.appendChild(text);
        }
      }
    }
  }

  figma.currentPage.appendChild(frame);
}

// Crea una interfaz en Figma basada en la especificación
function createInterfaceInFigma(spec) {
  const page = figma.createFrame();
  page.name = spec.name;
  page.resize(spec.width || 375, spec.height || 812);
  page.fills = [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }];

  // Crear secciones
  if (spec.sections && spec.sections.length > 0) {
    for (const section of spec.sections) {
      const sectionFrame = figma.createFrame();
      sectionFrame.name = section.name;
      sectionFrame.x = 0;
      sectionFrame.y = section.y || 0;
      sectionFrame.resize(spec.width || 375, section.height || 100);

      if (section.backgroundColor) {
        sectionFrame.fills = [{
          type: 'SOLID',
          color: hexToRgb(section.backgroundColor),
        }];
      }

      // Agregar elementos a la sección
      if (section.elements) {
        for (const element of section.elements) {
          if (element.type === 'text') {
            const text = figma.createText();
            text.characters = element.content;
            text.x = element.x || 0;
            text.y = element.y || 0;
            text.resize(element.width || 100, element.height || 30);
            if (element.fontSize) text.fontSize = element.fontSize;
            if (element.fontWeight === 'bold') text.fontWeight = 700;
            sectionFrame.appendChild(text);
          }
        }
      }

      page.appendChild(sectionFrame);
    }
  }

  figma.currentPage.appendChild(page);
}

// Utilidad: Convierte hex a RGB
function hexToRgb(hex) {
  const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  if (!result) return { r: 0, g: 0, b: 0 };
  return {
    r: parseInt(result[1], 16) / 255,
    g: parseInt(result[2], 16) / 255,
    b: parseInt(result[3], 16) / 255,
  };
}

figma.showUI(__html__, { width: 420, height: 560 });
