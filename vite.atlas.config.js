import {defineConfig} from 'vite'
export default defineConfig({root:'atlas',server:{host:'127.0.0.1',port:3191,strictPort:true,proxy:{'/api':'http://127.0.0.1:8787'}},build:{outDir:'../dist-atlas',emptyOutDir:true,target:'es2020'}})
