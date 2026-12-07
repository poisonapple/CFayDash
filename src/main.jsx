import React from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/dm-sans';
import './styles.css';
import { takeGoogleRedirect } from './googleRedirect.js';
import { App } from './App.jsx';

// Consume the one-time OAuth result and remove it from the address before rendering.
let googleReturn = takeGoogleRedirect();
function consumeGoogleReturn() {
  const result = googleReturn;
  googleReturn = null;
  return result;
}

createRoot(document.getElementById('root')).render(<App consumeGoogleReturn={consumeGoogleReturn} />);
