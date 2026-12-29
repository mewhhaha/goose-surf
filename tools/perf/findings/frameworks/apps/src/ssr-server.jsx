import React from'react';import{renderToString}from'react-dom/server';import App from'./ssr-app.jsx';export default()=>renderToString(<App/>);
