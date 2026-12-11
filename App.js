import React from 'react';
import {View} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { NavigationContainer, DarkTheme } from '@react-navigation/native';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { DataProvider } from './src/store/DataContext';
import { RemoteProvider } from './src/store/RemoteContext';
import ChatScreen from './src/screens/ChatScreen';
import MarketScreen from './src/screens/MarketScreen';
import GitHubScreen from './src/screens/GitHubScreen';
import { T, accents, toolAccent } from './src/theme';
import HubScreen from './src/screens/HubScreen';
import OracleStatusScreen from './src/screens/OracleStatusScreen';
import WestbahnScreen from './src/screens/WestbahnScreen';
import TasksScreen from './src/screens/TasksScreen';
import ApprovalsScreen from './src/screens/ApprovalsScreen';
import HistoryScreen from './src/screens/HistoryScreen';
import SettingsScreen from './src/screens/SettingsScreen';

const Tab = createBottomTabNavigator();
const Stack = createNativeStackNavigator();
const icons = { Zentrale: 'home-outline', KI: 'chatbubbles-outline', Aufgaben: 'checkbox-outline', Freigaben: 'shield-checkmark-outline' };
const appTheme = { ...DarkTheme, colors: { ...DarkTheme.colors, background: T.bg, card: T.surface, text: T.text, border: T.line, primary: T.accent } };

function Tabs() {
  const { bottom } = useSafeAreaInsets();
  const bottomPadding = Math.max(10, bottom);
  return <Tab.Navigator initialRouteName="Zentrale" screenOptions={({ route }) => ({
    headerShown: false,
    tabBarActiveTintColor: T.accent,
    tabBarInactiveTintColor: T.muted,
    tabBarLabelStyle: { fontSize: 11, fontWeight: '700' },
    tabBarItemStyle: { minHeight: 52 },
    tabBarStyle: { backgroundColor: T.surface, borderTopColor: T.line, height: 60 + bottomPadding, paddingTop: 8, paddingBottom: bottomPadding },
    tabBarIcon: ({ color, size, focused }) => {
      const paint=accents[toolAccent[route.name]]??accents.mint;
      return <View style={{width:49,height:30,borderRadius:15,alignItems:'center',justifyContent:'center',backgroundColor:focused?paint.bg:'transparent'}}>
        <Ionicons name={icons[route.name]} size={Math.min(size,21)} color={focused?paint.ink:color} />
      </View>;
    }
  })}>
    <Tab.Screen name="Zentrale" component={HubScreen} options={{ title: 'Start' }} />
    <Tab.Screen name="KI" component={ChatScreen} options={{ title: 'Chat', tabBarHideOnKeyboard: true }} />
    <Tab.Screen name="Aufgaben" component={TasksScreen} />
    <Tab.Screen name="Freigaben" component={ApprovalsScreen} />
  </Tab.Navigator>;
}

export default function App() {
  return <SafeAreaProvider>
    <StatusBar style="light" />
    <DataProvider>
      <RemoteProvider>
      <NavigationContainer theme={appTheme}>
        <Stack.Navigator screenOptions={{ headerTitleStyle:{fontWeight:'800'}, headerStyle: { backgroundColor: T.surface }, headerTintColor: T.text, contentStyle: { backgroundColor: T.bg } }}>
          <Stack.Screen name="Haupt" component={Tabs} options={{ headerShown: false }} />
          <Stack.Screen name="Markt" component={MarketScreen} options={{ title: "Markt-Agent" }} />
          <Stack.Screen name="GitHub" component={GitHubScreen} options={{ title: "GitHub-Agent" }} />
          <Stack.Screen name="Einstellungen" component={SettingsScreen} />
          <Stack.Screen name="Verlauf" component={HistoryScreen} />
          <Stack.Screen name="WESTbahn" component={OracleStatusScreen} />
          <Stack.Screen name="WESTbahn Diagnose" component={WestbahnScreen} />
        </Stack.Navigator>
      </NavigationContainer>
      </RemoteProvider>
    </DataProvider>
  </SafeAreaProvider>;
}
