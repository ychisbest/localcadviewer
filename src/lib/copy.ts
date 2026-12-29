import humanCopy from '../data/human_copy.json';

export type RouteKey = 'home' | 'stlViewer' | 'stlEditor';

export const copy = humanCopy;
export type RouteCopy = (typeof humanCopy.routes)[RouteKey];
