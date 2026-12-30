import React from'react';import{hydrateRoot}from'react-dom/client';import App from'./ssr-app.jsx';window.hydrateStart=performance.now();hydrateRoot(document.getElementById('root'),<App/>);
