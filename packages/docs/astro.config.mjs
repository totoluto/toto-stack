import {defineConfig} from 'astro/config';
import starlight from '@astrojs/starlight';
import starlightTypeDoc, {typeDocSidebarGroup} from 'starlight-typedoc';
import starlightLinksValidator from 'starlight-links-validator';

export default defineConfig({
    site: 'https://totoluto.github.io',
    base: '/toto-stack',
    trailingSlash: 'always',
    integrations: [starlight({
        title: 'toto-stack',
        logo: {src: './src/assets/logo.svg'},
        // Code blocks in the site palette. Expressive Code derives colours from these, so they must be literal values.
        expressiveCode: {
            themes: ['github-dark-default', 'github-light-default'],
            styleOverrides: {
                borderRadius: '0.75rem',
                borderColor: ({theme}) => (theme.type === 'dark' ? '#262626' : '#e2e4ec'),
                codeBackground: ({theme}) => (theme.type === 'dark' ? '#121212' : '#f8f9fc'),
                codeFontSize: '0.875rem',
                codeLineHeight: '1.7',
                uiFontSize: '0.8125rem',
                frames: {
                    editorTabBarBackground: ({theme}) => (theme.type === 'dark' ? '#0f0f0f' : '#f0f1f6'),
                    editorActiveTabBackground: ({theme}) => (theme.type === 'dark' ? '#121212' : '#f8f9fc'),
                    editorActiveTabIndicatorTopColor: ({theme}) => (theme.type === 'dark' ? '#87a2ff' : '#3f51b5'),
                    editorActiveTabIndicatorBottomColor: 'transparent',
                    terminalTitlebarBackground: ({theme}) => (theme.type === 'dark' ? '#0f0f0f' : '#f0f1f6'),
                    frameBoxShadowCssValue: 'none',
                },
            },
        },
        social: [{icon: 'github', label: 'GitHub', href: 'https://github.com/totoluto/toto-stack'}],
        editLink: {baseUrl: 'https://github.com/totoluto/toto-stack/edit/master/packages/docs/'},
        customCss: ['./src/styles/custom.css'],
        components: {SiteTitle: './src/components/SiteTitle.astro'},
        plugins: [
            starlightTypeDoc({
                entryPoints: ['../stack/src/index.ts', '../stack/src/client.ts', '../stack/src/shared.ts'],
                tsconfig: '../stack/tsconfig.json',
                sidebar: {label: 'TypeScript API', collapsed: true},
                typeDoc: {
                    name: 'Public API',
                    readme: 'none',
                    entryFileName: 'index.md',
                    excludeExternals: true,
                    excludePrivate: true,
                    excludeProtected: false,
                    sort: ['kind', 'alphabetical'],
                },
            }),
            starlightLinksValidator(),
        ],
        sidebar: [
            {label: 'Start here', items: [{autogenerate: {directory: 'start'}}]},
            {label: 'Build your app', items: [{autogenerate: {directory: 'guides'}}]},
            {label: 'Configure & deploy', items: [{autogenerate: {directory: 'operate'}}]},
            {label: 'HTTP API', items: [{autogenerate: {directory: 'http'}}]},
            typeDocSidebarGroup,
            {label: 'CLI reference', slug: 'reference/cli'},
            {label: 'Maintain', items: [{autogenerate: {directory: 'maintain'}}]},
        ],
    })],
});
