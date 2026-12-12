import React from 'react';
export const Store = React.createContext<any>(null);
export const useStore = () => React.useContext(Store);
